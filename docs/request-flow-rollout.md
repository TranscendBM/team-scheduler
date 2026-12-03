# 發稿流程修正：部署切換、回滾與舊版頁面行為

分支 `fix/request-flow-validation`(基準 `215681d`；上一輪審查基準 `2aa1e62`(再上一輪 `1526de5`)，本修訂是它之上的新 commit，SHA 見交付說明)。這份只是審查與日後部署用的說明，**這個分支尚未部署**。
本修訂：附件複本改成「每次操作獨占的路徑」(`final/{opId}-{序號}-{檔名}`)，已發布的複本在後端也不會被其他完成或編輯操作覆蓋；下載 token 只在發布前設定一次，與發布的物件一致；失敗清理只刪這次操作獨占、沒被引用的複本，結果或版本無法確認就保留並記錄待清理；回滾必須保留支援 `final/` 的 `previewFile`、`notifyOnAssign`、`notifyOnReassign`。
本輪再補：編輯移除 `final/` 附件時，只刪「交易裡讀到的舊附件紀錄」上的物件版本(帶 generation 前置條件)；結案清理把「是否仍被引用」與「有沒有可信 generation」分開判斷，並**逐一**處理附件：只移除已確認刪除或確認不存在的附件紀錄(交易合併回目前清單)，部分成功時不會留下失效連結，也不會用舊快照覆蓋並行的新資料；**路徑無法安全解析的附件不算已清理**(無法解析路徑不等於物件不存在)，原紀錄與 URL 保留並記人工確認原因。

## 上線阻擋項一覽(尚未解決的都不能部署)

1. **`transcend-design` 站台**：仍在使用、跑舊流程，Rules 一生效就會壞(下一節，方案 A 待核准)。
2. **正式環境已部署的 `storage.rules` 是否符合相依前提**：附件複本防護依賴「最後的 catch-all 全擋、`attachments` 底下只有單層 match」，我這邊無法查證(見「附件的版本與寫入權限」)；不成立就改走「待核准：Storage Rules 加強提案」，那時 Storage Rules 變更也是阻擋項。
3. **真實 Cloud Storage 驗證(正式部署前的停點)**：必須在**隔離的測試 Firebase 專案**用真實 Cloud Storage 跑完「驗收條件」第 1~3 項與第 7 項，**不能用 Emulator 結果取代**；沒做完就**不得進入正式部署**(見「切換順序」步驟 0)。最關鍵的是複製回應有沒有帶可信 `generation`：沒有的話，凡是需要建立新複本的提交或編輯都會失敗(見下面「複製回應拿不到可信 generation」)。**進度(2026-12-03)：已在隔離測試專案 `team-scheduler-test` 驗證其中一部分(複製回應帶 generation、版本前置條件、原 URL 下載、結案清理的人工確認保護；見「隔離雲端測試專案的驗收前提與目前狀態」)，其餘項目仍未做，這個停點仍然有效。** 兩個瀏覽器分頁的操作也還沒驗證(見「還沒在真實瀏覽器驗證的場景」)。

## 阻擋項 1：transcend-design 站台(未解決前不能部署 Rules)

只更新 `ts-mkd` 不夠。`transcend-design` 與 `ts-mkd` 共用同一個 Firebase 專案、同一份 Firestore Rules 與 Functions。以下是 2026-12-02 唯讀查到的證據(只對兩個站台做公開的 GET/HEAD 請求，沒有登入、沒有寫入、沒有碰任何資料)：

| 證據 | 結果 |
|---|---|
| `https://transcend-design.web.app/` 與 `https://ts-mkd.web.app/` 的首頁 | 都回 200，**不是轉址頁**；兩者 `index.html` 的 ETag 與 Last-Modified(2026-12-01 04:10:47 GMT)完全相同 |
| 兩個站台的 JS 包 `assets/index-bFfQM9Wd.js` | 大小都是 1,731,765 bytes，SHA-256 前 16 碼都是 `0217e4b1212799e8`，內容一致 |
| 包內的 Firebase 設定 | 兩個包都指向 `team-scheduler-dc7ce`(authDomain、storageBucket、`asia-east1-team-scheduler-dc7ce.cloudfunctions.net`) |
| 包內是否有新流程 | `pendingAttachments`、`reviewRequest` 都是 0 次；仍含 `assignedDesignersNames`，即舊的直寫核准/改派流程 |
| 程式碼對這個站台的依賴 | `functions/index.js` 的 `SITE = 'https://transcend-design.web.app'`：**所有通知信的按鈕連結**(含 #/requests、#/my-requests、#/leave、#/outings 等)都指向 `transcend-design`；`avatarProxy` 的允許來源也含兩個站台；`TESTING.md` 以它為系統網址 |
| 部署歷史 | `firebase.json` 以「雙站台部署」加入(commit `c972c03`)，`npm run deploy` 預設兩站一起更新；repo 內 `redirect-old-site/` 的轉址頁沒有掛在 `firebase.json` 裡，現在兩站都是完整應用 |

結論：`transcend-design` 目前是**仍在使用中的完整應用**(通知信連結都導到這裡)，而且跑的是舊的新建需求、核准、改派直寫流程。新規則上線後，這個站台上：新建需求被擋、主管與代理人核准/事後編輯被擋(舊分頁行為相同，而且**不是暫時的，重新整理也不會好**，因為它的 Hosting 沒更新)。

**無法驗證的部分**：兩個站台實際各有多少人在用(沒有 Hosting 的存取紀錄權限)；Firebase Auth 的授權網域是否仍含 `transcend-design.web.app`。這兩項都不能拿來證明「沒人用」，所以按「仍在使用」處理。

### 相容方案(請擇一，先不要動 `transcend-design`)

| 方案 | 內容 | 評估 |
|---|---|---|
| A. 兩站同一版、同一維護窗口部署(建議，**待你核准**，詳見下一章「方案 A」) | 兩個站台本來就是同一個 build。`ts-mkd` 驗證過後，在同一個切換視窗內用 `hosting:transcend-design` 再部署一次同一個 `dist`，兩站行為一致 | 不需要改程式；需要在核准部署時把範圍寫成兩個站台，仍不使用不帶範圍的 `deploy` |
| B. 把 `transcend-design` 改成轉址到 `ts-mkd` | 用 `redirect-old-site` 那種頁面。注意通知信連結帶 `#/路徑`，轉址頁要保留 hash，否則信裡的連結會落到首頁；Firebase Auth 與 localStorage 登入狀態是各網域獨立的，使用者要在 `ts-mkd` 重新登入 | 需要新增站台設定與測試，不能直接用現成頁面 |
| C. 規則暫時相容舊流程 | 規則同時接受 11 欄新建與直接核准 | **不建議**：等於不封舊的直寫路徑，違背這次修正的目的 |
| D. 通知信連結改指 `ts-mkd` | 改 `functions/index.js` 的 `SITE` | 只解決新寄出的信，舊信與書籤仍會到 `transcend-design`；單獨做不夠，要搭配 A 或 B |

建議 A(待核准)，所有部署指令與回滾步驟都把 `transcend-design` 當成第二個要處理的站台。

## 方案 A：待核准的切換方案(尚未核准，不會自動執行)

`ts-mkd` 與 `transcend-design` 使用**同一份已驗證的 `dist`**(只 build 一次)，在**同一個維護窗口**依序更新。兩站與這次的 Functions、Rules 都在同一個 Firebase 專案 `team-scheduler-dc7ce`，共用同一份 Firestore Rules 與 Functions。**部署範圍一律用 `--only` 指定，不得包含 Storage Rules**(`storage`、`storage.rules`)；也不使用不帶範圍的 `firebase deploy`，不使用 `--only hosting`(會同時更新兩站，失敗時分不清停在哪一站)。

### 部署單位與彼此的依賴

| 單位 | 內容 | 部署範圍 |
|---|---|---|
| Functions(10 個) | 五個新 callable：`reviewRequest`(核准、事後編輯)、`completeRequestAttachments`(後端驗證附件、複製成複本、解鎖)、`cancelRequestUpload`(取得取消權、清理、刪未完成的需求)、`editRequest`(編輯欄位與附件：新增/移除/替換)、`confirmRequestSubmission`(完成的回應遺失後確認同一次提交)；五個既有函式的行為修改：`previewFile`(接受複本路徑)、`notifyOnAssign` / `notifyOnReassign`(寄信前驗證收件人，附件連結接受複本路徑)、`cleanupOnDelete`(需求刪除後的清理：**不再用整個資料夾前綴刪除**，只刪有可信 generation 的 `final/` 複本)、`cleanupOldAttachments`(結案後清理，同樣規則) | `functions:reviewRequest,functions:completeRequestAttachments,functions:cancelRequestUpload,functions:editRequest,functions:confirmRequestSubmission,functions:previewFile,functions:notifyOnAssign,functions:notifyOnReassign,functions:cleanupOnDelete,functions:cleanupOldAttachments` |
| Hosting(兩個站台) | 審核頁改呼叫 callable，編輯保存「開始改的那一刻的原始值」；送出需求改成「先以空附件清單建立、上傳、呼叫後端完成」；編輯(欄位與附件)改呼叫 `editRequest`；我的需求可取消中斷的需求(後端處理) | `hosting:ts-mkd` 與 `hosting:transcend-design`，分兩次部署同一個 `dist` |
| Firestore Rules | 封掉客戶端直接核准/事後編輯；建立需求要帶 `pendingAttachments` 且 `attachments` 必須是空清單；客戶端不能寫附件清單、不能改或解除 `pendingAttachments`；鎖住的需求提交人不能改、不能自己刪 | `firestore:rules` |

**不在範圍內**：`storage`(Storage Rules)、`firestore:indexes`、上面列出以外的其他 Functions。**這個分支不修改 `storage.rules`，這輪的修法也不需要修改它**(見下一節「附件的版本與寫入權限」)；基準 `215681d` 的 `storage.rules` 是「他部門申請人只能讀自己需求的附件」那一版，正式環境目前跑的是另一個還原版(只存在於主要資料夾尚未提交的修改)，加入 storage 範圍會把它蓋回去。

### 附件的版本與寫入權限(為什麼不需要改 Storage Rules)

問題：`storage.rules` 允許提交人在需求待審核時對 `attachments/{requestId}/{檔名}` 新增、覆蓋、刪除。如果後端只是「在交易外確認檔案存在」再寫入 Firestore，驗證與寫入之間、以及解鎖之後到審核之前，提交端仍可刪除或覆蓋檔案，已解鎖的需求就會引用到缺檔或錯誤版本。重查一次檔案只是縮短視窗，不會消除。

做法(`functions/requestUploads.js`)：
1. 後端驗證客戶端上傳的物件(存在、大小、資料夾裡沒有多餘檔案)，記下當時的內容雜湊(md5)與 generation。
2. 把物件複製到**這次操作獨占**的路徑 `attachments/{requestId}/final/{opId}-{序號}-{檔名}`(`opId` 是每次呼叫隨機產生的)，複製時指定來源 generation，並確認複本的雜湊與大小跟驗證時一致。因為路徑獨占，重複的完成呼叫、另一個編輯操作都不可能寫到同一個路徑，**已發布的複本在後端也不會被其他操作覆蓋**；轉接器還對目的物件帶「必須不存在」的前置條件(第二道保險)。
3. 下載憑證(token)只在複本發布**之前**設定一次，設定後重新讀取物件，確認複本的 generation、雜湊與驗證時一致、而且 URL 的 token 是物件上有效的 token，才把它寫進 Firestore；發布之後沒有任何操作會再動 token，重試(回報已完成)直接沿用已發布的結果，不重設 token、不換複本。
4. Firestore 的附件清單只引用 `final/` 底下的複本，並記錄每個附件的 `sourcePath`(客戶端上傳的位置，用來辨識「同一次提交」)與 `generation`；客戶端上傳的原檔在寫入成功後才刪(盡力而為)。
5. 現有 `storage.rules` 只有 `match /attachments/{requestId}/{fileName}`(單一層)允許客戶端寫，更深一層的路徑落到最後的 `match /{allPaths=**} { allow read, write: if false }`，所以 `final/` 底下的複本客戶端不能新增、覆蓋、刪除，也不能用 SDK 讀(下載連結帶憑證，不經過規則，預覽與下載照舊)。

結果：驗證與複製之間來源被刪或被換，複製會失敗或雜湊不符，完成被拒、需求維持鎖定；複製之後來源怎麼動，都不影響已引用的複本；已解鎖的需求引用的一定是驗證過、客戶端與其他後端操作都改不到的版本。

**失敗時的清理(只刪「確認由這次操作建立、沒被發布、而且記錄了確切 generation」的複本)**：
- **generation 只來自「複製回應」**：複製成功時，回應裡帶這次建立的物件版本，才記下來。**不會**用事後 stat 查到的「目前版本」補填，也**不會**在沒有 generation 時退回無條件刪除(轉接器的 `remove` 在明確要求 `ifGenerationMatch` 卻沒有值時直接拒絕)。
- 先重新讀 Firestore：文件已經引用這個複本 → 這次其實發布成功了(例如寫入成功但回應遺失，或交易結果不明但其實已提交)，物件與 token **完全不動**、也不留待清理記錄。
- 沒被引用，而且**確認由這次建立**(有 generation)：提交結果確定沒成功 → 用記錄的 generation 當前置條件刪除；提交結果無法確認、讀不到文件 → 保留，記為 `auto`。
- **複製被拒或結果不明就不碰物件**：複製回 412(目的路徑已被別的物件佔住，路徑上的東西不是這次建立的)、結果不明(例如逾時、連線中斷)、複製成功但回應沒有 generation → 不刪、也不 stat 目的路徑，記為 `manual`。複製回 404(來源不存在)確定沒建立任何東西，不留記錄。
- 刪除時版本對不上(412，物件已被換成別的版本) → 保留，記為 `manual`；其他刪除失敗(暫時性錯誤) → 保留，記為 `auto`。
- `pendingFinalCleanup` 每筆是 `{path, generation, retry, reason}`：
  - `retry: 'auto'`(**可自動重試**)：確定是這次建立的複本(有 generation)、只是還沒能刪掉。`reason`：`commit-unconfirmed`(提交結果待確認)、`document-unreadable`(讀不到文件)、`delete-failed`(刪除暫時失敗)、`removed-by-edit`(編輯移除的 `final/` 舊附件，見下)。下一次**成功的完成或編輯**會重新檢查：已被文件引用 → 只移除記錄；沒被引用 → 帶同一個 generation 再刪；版本對不上 → 改記為 `manual`，不再自動處理。
  - `retry: 'manual'`(**需人工確認**)：`reason`：`copy-rejected`(412)、`copy-outcome-unknown`、`copy-generation-missing`、`generation-mismatch`、`removed-no-generation`(編輯移除的 `final/` 舊附件紀錄沒有可信 generation)。自動清理(包括之後每一次 sweep)**一律不碰**，避免下一輪又刪到同一個物件；舊格式(沒有 `retry` 欄位)或沒有 generation 的記錄也視同 manual。
- **編輯移除 `final/` 附件**：被移除的舊附件，路徑與可信 generation **取自交易裡讀到的舊附件紀錄**(不採用客戶端傳入的版本，也不用 list/stat 查到的目前版本補填)，和附件清單的變更**在同一個交易**記進 `pendingFinalCleanup`；交易成功後才用 `ifGenerationMatch` 刪除那個版本。有可信 generation → `auto`(`removed-by-edit`)，暫時性失敗由下一次成功的完成/編輯用**同一個 generation** 重試，版本不符(412)改記 `manual`；沒有可信 generation → `manual`(`removed-no-generation`)，保留物件；該路徑已有 `manual`(或舊格式)記錄時保留原記錄，不降級成 `auto`。交易失敗或結果不明時什麼都不刪(舊附件可能仍被引用，也不會有記錄)；寫入成功但回應遺失時，記錄已在同一個交易寫下，不會遺漏或被重試覆寫(重試同一份編輯會被 `attachments-changed` 擋下)。第一層的舊格式附件與客戶端暫存原檔維持照路徑刪除(既有相容行為)。
- **整個資料夾的清理(取消、需求被刪除、結案後清理)一律不用前綴刪除**，三個入口共用 `clearRequestObjects`：第一層的暫存原檔、舊需求附件照路徑刪；`final/` 只刪「有可信 generation」的複本、一律帶 generation 前置條件。可信 generation = 後端在**複製回應**裡取得、記在 Firestore 的版本(`attachments[].generation`，或 `auto` 待清理記錄)；list 或 stat 查到的「目前版本」**不能**當歸屬證明。沒有可信版本、記錄是 `manual`、版本對不上(412)、路徑不認得的 `final/` 物件一律保留，**沒有清理記錄也不代表可以刪**。各入口的差別見下面「清理入口與人工清理步驟」。
- **複製回應拿不到可信 generation → 凡是需要建立新複本的提交或編輯，都會在 Firestore 寫入新附件前失敗**(不只是留下孤兒物件)：`copyToFinal` 取不到 generation 就回 `object-changed`，完成或編輯被拒(新需求維持鎖定、編輯的欄位與附件都不變)，複製出來的物件保留並記為 `manual`。**範圍**：新需求有附件的提交(`completeRequestAttachments`)、編輯時新增或替換附件(`editRequest` 的 `add`)。**不受影響**：沒有附件的提交、只改文字欄位的編輯、只移除附件的編輯(不建立新複本)。所以**若真實 Cloud Storage 的複製(rewrite)回應不帶 `resource.generation`，所有「有新附件」的提交與編輯都會失敗**；**已在隔離測試專案 `team-scheduler-test` 的真實 Cloud Storage 驗證回應有帶(2026-12-03)，但正式環境尚未驗證**，仍是正式部署前的停點(見「驗收條件」第 1、7 項與「切換順序」步驟 0)，Emulator 的結果**不能取代**。
- 重複的完成呼叫：後到的發現已經有人用同一份附件完成了，只清自己獨占的複本並回報「已完成」，絕不動先到的複本。這些都有 Emulator 測試，事件順序由 hooks 明確控制(`functions/test/requestUploads.test.js` 的「競態」)，並且用真實 Storage 規則驗證客戶端不能動 `final/`(`functions/test/requestUploadLifecycle.test.js`)。

**相依前提(上線前必須確認，這是阻擋項)**：這個設計依賴「正式環境實際部署的 `storage.rules` 仍有那條全擋的 catch-all，而且沒有更寬的 `attachments/{requestId}/{allPaths=**}` 允許」。已知正式規則與 Git 基準版有差異(讀取規則被還原過)，差異是否只限於讀取，**我這邊無法查證**(沒有權限讀取已部署的規則)。部署 Rules/Hosting 之前，請在 Firebase 主控台 Storage → 規則(唯讀檢視即可)確認：(1) 最後有 `match /{allPaths=**} { allow read, write: if false; }`；(2) `attachments` 底下只有單層 `match /attachments/{requestId}/{fileName}`。兩項有一項不成立，這個修法的防護就不成立，**停止部署**，改走下面「待核准」的 Storage Rules 提案。

舊需求的附件仍在 `attachments/{requestId}/{檔名}` 那一層：維持原狀，仍可預覽、下載，**也仍然可以被提交人在待審核時覆蓋或刪除**(這是這次修正之前就有的行為，不在這次範圍；要根治見下面的提案)。

### Storage bucket 的可信設定(專案 ID ↔ bucket)與停止條件

**只換 Firebase 專案不會讓 Storage 隔離**：Functions 以前把正式 bucket 寫死，換專案後仍會操作正式 bucket。現在 bucket **只由「執行中的專案 ID」查伺服端已核准的對應表決定**(`functions/bucketConfig.js` 的 `APPROVED_BUCKETS`)，**不從前端參數、附件 URL 或 Firestore 資料決定，也沒有環境變數可以填 bucket 名稱**(只把寫死的名稱改成可填的環境變數不算修正)：

| 環境 | 專案 ID | 已核准的 bucket |
|---|---|---|
| 正式 | `team-scheduler-dc7ce` | `team-scheduler-dc7ce.firebasestorage.app` |
| 本機 Emulator 測試與 Functions 單元測試(`npm test`、`npm run test:rules`) | `demo-team-scheduler-rules` | `demo-team-scheduler-rules.appspot.com`(名稱與正式不同；與 Firebase CLI 對 demo 專案預設的 bucket 一致) |
| 隔離的雲端測試專案 | 已有 `team-scheduler-test` → `team-scheduler-test.firebasestorage.app` 這一列(2026-12-03 核准，隨備份提交進 `fix/request-flow-validation`，SHA 見交付說明；尚未合併 main、尚未部署)；其他隔離專案要先在 `APPROVED_BUCKETS` 新增一列(程式變更、經審查、部署到該測試專案)，bucket 必須是**該專案自己的**，不得是正式 bucket | — |

**同一個已核對的 bucket** 用於：Admin Storage 轉接器(列表、讀取、複製、刪除)、下載 URL 產生、`previewFile`、通知信與結案清理的網址驗證(HTTPS、可信主機、**目前環境的 bucket**、正確需求路徑、有 `storagePath` 時必須與 URL 完全一致)。

**在發出任何 Storage 請求前怎麼核對**：每次取得 bucket 都先核對「專案 ID(`FIREBASE_CONFIG` / `GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT`，有多個來源必須一致) → 已核准的 bucket」，再核對轉接器**實際開啟**的 bucket 名稱就是核准的那個；核對在碰到 Storage 之前完成。**以下任何一項成立就停止**，所有 Storage 操作(列表、讀取、複製、刪除、預覽、網址驗證)丟出可辨識的 `StorageConfigError`(`code: storage-config-invalid`，`reason` 標明原因)，**不退回正式 bucket**；冷啟動時 Cloud Logging 也會有 ERROR「Storage 設定核對失敗，所有 Storage 操作都會被拒絕」：
- `project-id-missing`：取不到專案 ID。`project-id-conflict`：多個來源的專案 ID 不一致。
- `bucket-not-approved`：專案不在核准表。
- `production-bucket-on-other-project`：非正式專案(包含 `demo-*`)被對應到正式 bucket。
- `emulator-with-production-bucket`：Emulator 環境配到正式 bucket。
- `opened-bucket-mismatch`：轉接器實際開啟的 bucket 與核准的不同。

**Functions 測試的啟動檢查(只用於測試，不影響正式環境的正常執行)**：`functions/test/setup-env.mjs`(`node --import`，在載入 Functions 與 Firebase Admin 之前執行；`npm test`、`test:integration` 與 `npm run test:rules` 的整合測試都使用)會先檢查**繼承的環境**(`FIREBASE_CONFIG`、`GCLOUD_PROJECT`、`GOOGLE_CLOUD_PROJECT`、`STORAGE_BUCKET` 等)：
- **`FIREBASE_CONFIG` 支援兩種格式，跟 Firebase Admin SDK 一樣**：以 `{` 開頭＝**內嵌 JSON**；否則是 **JSON 檔案的路徑**(SDK 會從檔案載入專案與 bucket)。啟動檢查在載入 SDK 之前兩種都處理：讀檔或解析，驗證內容是設定物件(`projectId`、`storageBucket` 若存在必須是非空字串)，並把它們納入專案／bucket 衝突檢查。空字串視為未設定(SDK 也是)。
- **在載入 Functions 或 Firebase Admin SDK 之前以非零狀態結束**(`[test-env:原因]` 寫到 stderr)的情況：指向正式專案或正式 bucket(`production-project`、`production-bucket`)；專案來源互相矛盾(`project-conflict`)；專案與 bucket 矛盾或 bucket 與核准的不同(`bucket-conflict`)；專案不在核准表(`project-not-approved`)；**設定檔讀不到(`firebase-config-unreadable`)、JSON 格式錯誤(`firebase-config-invalid-json`)、內容不是設定物件或欄位型別錯誤(`firebase-config-invalid`)——這些錯誤設定一律不當成「未設定」**，否則 SDK 之後仍會從檔案載入正式專案與 bucket。
- **不能用 demo 值掩蓋錯誤設定**：失敗時不覆蓋、不改用 demo 繼續、不開啟 bucket、不發出任何 Storage 請求。只有「確實沒有設定專案、也沒有任何矛盾」才沿用 demo 預設。錯誤訊息**只有原因碼與固定說明**：不插入 projectId、bucket 名稱、環境變數值、設定檔路徑、檔案內容或底層錯誤原文(它們可能含憑證或機敏路徑)；子程序測試用獨一無二的假值斷言標準輸出與錯誤輸出都不含這些值。
- 完全沒有指定專案時，才使用核准的 `demo-team-scheduler-rules` 與它的 demo bucket(所以預覽、通知等測試的 URL fixtures 都是 demo bucket)。
- 純函式測試用 mock；需要實際 Storage 的測試只連本機 Emulator。這個檢查有獨立子程序測試(`test/testBootstrap.test.js`，用暫存的假設定檔與假 Storage 計數器)：無設定選到 demo；合法的 demo 設定檔(檔案或內嵌)通過且載入後仍選到 demo；正式專案、正式 bucket、檔案不存在或無法讀取、不是合法 JSON、不是設定物件、格式錯誤的內嵌 JSON、與其他環境變數衝突，**都在載入 SDK／Functions 前非零退出**(退出碼 1、有對應原因、沒有走到載入標記、不輸出檔案內容)，子程序的 Storage 指向一個只計數的假伺服器，**拒絕案例的 Storage 請求數都是 0**。已知範圍：`bucketConfig.js` 在 Functions 執行時只讀內嵌 JSON 形式的 `FIREBASE_CONFIG`(Cloud Functions runtime 設的就是內嵌 JSON)；測試啟動檢查比它嚴格，會把檔案路徑形式也驗證過再放行，沒有改動正式 Functions 的行為。

**部署與驗收前的核對(不需要任何 Storage 請求)**：(1) `firebase use` / `--project` 與要部署的環境一致；(2) 審查 `APPROVED_BUCKETS` 的變更(新增的隔離專案列只能對應自己的 bucket)；(3) `npm test` 內的 `bucketConfig.test.js` 通過(含「設定錯誤時 Storage 呼叫數 = 0」)；(4) 部署後在目標專案確認 Cloud Logging 沒有上述 ERROR。**不得用正式 bucket 來通過隔離驗收**：隔離測試專案的所有驗收只能使用該專案自己的 bucket 與資料。未部署任何函式；測試專案的真實雲端驗收見下一節。

### 隔離雲端測試專案的驗收前提與目前狀態(真實 Cloud Storage 驗收的先決條件)

**真實 Cloud Storage 驗收只能在「已確認的隔離測試專案」進行。** 開始前必須先做**唯讀**核對，全部成立才能繼續；任何一項不成立就**停止並回報**，不要自行建立資源、借用正式憑證或正式 bucket、修改或部署 Storage Rules，也不要拿 Emulator 結果當成真實驗收：
1. 有**不同於正式環境的獨立 Firebase／Google Cloud 專案**(專案 ID 不是 `team-scheduler-dc7ce`)。
2. 有**由該測試專案擁有的獨立 bucket**(可用該專案的資源清單確認歸屬；bucket 名稱不得是正式 bucket)。
3. 執行身分是**只對該測試專案有權限**的身分(不是同時能操作正式專案的帳號或憑證)，權限足以做驗收。
4. 程式核准表(`functions/bucketConfig.js` 的 `APPROVED_BUCKETS`)已有一列把該專案 ID 對應到它自己的 bucket(經審查的程式變更)。
5. 所有操作明確指定測試專案與 bucket(`--project`、bucket 名稱)，不依賴 CLI 預設目標(`.firebaserc` 的預設是正式專案)。
6. 不必修改或部署 Storage Rules 就能測。

**2026-12-03 稍早的核對沒有通過(當時沒有任何隔離專案、bucket 或受限身分)，已停止，沒有執行任何雲端驗收。** 之後管理員開通了下面的資源，核對通過才開始真實雲端驗收；**仍然沒有部署任何函式或網站，沒有改 Storage Rules 或 IAM，沒有寄信，沒有接觸正式專案、正式 bucket 或正式站台。**

**已核准的測試專案與 bucket 對應(程式變更)：** `functions/bucketConfig.js` 的 `APPROVED_BUCKETS` 新增一列 `'team-scheduler-test': 'team-scheduler-test.firebasestorage.app'`(只多 2 行：一行註解、一行對應；正式專案與 Emulator 的對應、驗證邏輯都沒動)。這是程式變更，**隨備份提交進 `fix/request-flow-validation` 分支(SHA 見交付說明)，尚未合併 main、尚未部署**。因為沒有把函式部署到測試專案，這一列目前只被「本機執行的驗收程式」與測試啟動檢查(`testEnvGuard`，此後把這個專案視為已核准)使用。

**身分與連線方式：** 測試服務帳戶 `team-scheduler-qa`，由管理員授權的 Google 帳號以模擬身分取得 600 秒短效憑證(沒有建立金鑰、沒有改本機預設憑證；憑證只存在執行程序的記憶體，不印出、不寫檔)。驗收是在本機直接呼叫專案核心程式與 Storage 轉接器，連到真實的測試專案 Firestore 與測試 bucket，**不部署函式**。每次執行前核對：核准表對應 = 測試專案與測試 bucket 且都不是正式、Firestore 專案 ID 是測試專案且沒有 host 覆寫、Storage 端點是真實 Cloud Storage、環境裡沒有任何 Emulator 變數或其他憑證、轉接器實際開啟的 bucket 名稱與核准的相同。資料都是合成的，唯一驗收 ID 命名，清理只刪本輪確定建立的精確路徑(帶本輪記錄的 generation)與文件。

**隔離測試專案 `team-scheduler-test` 的真實 Cloud Storage 結果 A：附件複製、下載與版本保護(18 項全過)**

| 項目 | 結果 | 範圍 |
|---|---|---|
| 複製與 Firestore 紀錄 | 通過：複製回應的 `generation`、複本實際版本、Firestore 保存的版本三者相同；複製時指定的來源版本等於上傳時的版本；md5 與大小一致 | 完整流程：`completeRequestAttachmentsCore`(真實 Firestore + Cloud Storage) |
| 原 URL 下載 | 通過：用 Firestore 保存的原 URL、不帶任何授權標頭，HTTP 200 且內容與假檔逐位元組一致 | 同上 |
| 目的路徑已有物件 | 通過：複製回 **412**，原內容與版本不變 | **API 驗證**(轉接器 `copy`) |
| 錯誤 generation 刪除 | 通過：回 **412**，物件仍在；正確 generation 才能刪除 | **API 驗證**(轉接器 `remove`) |
| 來源版本已不存在 | 通過：回 **404**，沒有改用最新版建立複本；指定現存版本則複製成功，回應版本等於複本實際版本 | **API 驗證**(轉接器 `copy`) |

**隔離測試專案 `team-scheduler-test` 的真實 Cloud Storage 結果 B：結案清理時，待人工確認的附件優先於 `auto` 清理(24 項全過)**

情境：一筆合成的結案需求(`status: completed`)有兩個附件。**受保護附件**：物件確實存在、Firestore 保留可下載的原 URL，但紀錄上的 `storagePath` 與 URL 解出的路徑不一致(嚴格驗證判定無法解析，`diagnose` 原因 `url-storagepath-mismatch`)，同時 `pendingFinalCleanup` 有一筆指向該物件、generation 與物件實際版本相符的 `retry: 'auto'`。**正常附件**：同筆需求裡沒有衝突的 `final/` 附件，帶可信的原 generation。直接呼叫專案的結案清理核心(`purgeCompletedRequestFiles` + `settlePurgedAttachments`)，只處理這一筆需求，**沒有對整個測試資料庫跑排程**。在真實 Storage 轉接器外層記錄「刪除嘗試」，在 bucket 物件層另外記錄「實際送出的刪除請求」；若程式嘗試刪受保護路徑，先記錄這次嘗試，阻止送出並判定失敗(本輪沒有任何攔截)。

| 輪次 | 受保護附件：刪除嘗試 / 實際請求 | 正常附件：刪除嘗試 / 實際請求 | 受保護附件原 URL(不帶授權標頭) |
|---|---|---|---|
| 首次 | 0 / 0 | 1 / 1(帶原 generation) | HTTP 200，內容不變 |
| 重跑(重新讀文件) | 0 / 0 | 0 / 0 | HTTP 200，內容不變 |
| 重跑(沿用首次的舊快照，模擬事件重送) | 0 / 0 | 0 / 0 | HTTP 200，內容不變 |

每一輪都確認：受保護物件與版本不變；原附件紀錄與 `auto` 紀錄原樣保留；`attachmentPurgeReview` 始終只有 1 筆；沒有 `attachmentsPurgedAt`。首次只移除正常附件的 Firestore 紀錄(清單剩 1 筆)，全部刪除請求只有正常附件那 1 次。**清理**(不計入上面的請求數)：用本輪記錄的 generation 刪除受保護物件 1 次、刪除本輪文件；清理後前綴下剩餘物件 0、剩餘文件 0。

**這兩輪實際驗證了什麼、沒有驗證什麼**

- **已在隔離測試專案 `team-scheduler-test` 的真實 Cloud Storage 驗證**：複製回應帶可信 `generation`(Emulator 之外第一次確認)；複製目的不覆蓋、刪除版本前置條件、來源版本不存在的行為；Firestore 保存的原 URL 實際下載；`completeRequestAttachmentsCore` 完整流程；結案清理核心與 Firestore 回寫(**僅「URL 與 `storagePath` 不一致」這一種衝突形態**，對單一需求直接呼叫)。
- **這輪沒有跑真實雲端，不要標為已驗證**：取消(`cancelRequestUploadCore`)、編輯移除(`editRequestCore`)、需求刪除觸發器(`handleCleanupOnDelete`)、結案清理的其他衝突形態(指向其他 bucket 的 URL、未驗證的 `final/` 紀錄、檔名過長無法解析、部分成功與 503)——這些仍只有 Emulator 與模擬轉接包裝的結果。
- **仍未驗證**：實際排程觸發(`cleanupOldAttachments` 的 `onSchedule`，以及 `runCleanupOldAttachments` 對全庫的查詢與逐筆處理)、瀏覽器上傳(客戶端 SDK 寫第一層暫存位置)、Storage Rules(測試專案沒有部署 Rules，這輪沒有驗證 Rules 對客戶端寫入的限制)、callable 認證(`onCall` 的 `request.auth`)、函式部署後的雲端執行環境(專案環境變數、`FIREBASE_CONFIG`)、兩個瀏覽器分頁、舊版畫面的瀏覽器層操作。
- **「正式部署前的停點」仍有效**：以上只是其中一部分，其餘項目沒做完前不得進入正式部署。**以上全部在隔離測試專案完成，不是正式環境的驗收**：正式專案、正式 bucket、已部署的 `storage.rules`、正式站台都沒有驗證。

### 函式清單、部署範圍與回滾相容性

這個分支新增五個 callable，並修改五個既有函式的行為。**基準 `215681d` 沒有那五個 callable**，所以不能「用基準版重新部署」把它們退回去；要讓它們消失只能 `firebase functions:delete`(正式環境操作，需要另外核准)，通常不需要，也不建議(見下表)。

| 函式 | 基準 `215681d` | 這個分支 | 回滾時 |
|---|---|---|---|
| `reviewRequest`(callable) | **沒有** | 新增：核准、事後編輯的伺服器端驗證 | **保留**。沒人呼叫就沒作用；新版分頁仍開著時還會用到。不能用基準版重部署 |
| `completeRequestAttachments`(callable) | **沒有** | 新增：驗證、複製成複本、解鎖 | **保留**。回滾後仍開著的新版分頁要靠它完成上傳；不能用基準版重部署 |
| `cancelRequestUpload`(callable) | **沒有** | 新增：取得取消權、清檔案、刪未完成的需求 | **保留**。用來處理回滾前後留下的未完成需求 |
| `editRequest`(callable) | **沒有** | 新增：編輯欄位與附件(新增、移除、替換)，同一個交易 | **保留**。回滾後仍開著的新版編輯頁要靠它 |
| `confirmRequestSubmission`(callable) | **沒有** | 新增：完成的回應遺失後確認同一次提交 | **保留** |
| `previewFile`(onRequest) | 有 | 預覽/下載代理接受 `final/` 複本路徑(向下相容，舊路徑照舊) | **不要退回基準版**：基準版的驗證會拒絕 `final/` 路徑，新流程完成的附件就預覽不了。新版同時接受兩種路徑，保留沒有副作用 |
| `notifyOnAssign`、`notifyOnReassign`(觸發器) | 有 | 寄信前重新驗證收件人；附件連結接受 `final/` 路徑 | **不要退回基準版**：`215681d` 的通知函式只認 `attachments/{id}/{檔名}`，退回後信裡新流程的附件會顯示「連結無效」(測試：`functions/test/assignmentNotice.test.js` 的附件連結項，發稿與改派都測，寄信用 mock)。新版同時接受兩種路徑，保留沒有副作用 |
| `cleanupOnDelete`(觸發器) | 有(整個 `attachments/{id}/` 前綴刪除) | 只刪第一層檔案與「刪除前文件快照裡有可信 generation」的 `final/` 複本(帶 generation 前置條件)；沒有可信版本的 `final/` 保留並寫 log | **不要退回基準版**：基準版的前綴刪除會把「複製被拒、結果不明、沒有 generation」而保留、等人工確認的複本一起刪掉 |
| `cleanupOldAttachments`(排程) | 有(同樣前綴刪除) | 同上；逐一處理附件，只移除已確認刪除/不存在的附件紀錄，其餘保留，全部處理完才標記已清理 | **不要退回基準版**，理由同上 |
| 其他所有函式 | 有 | 沒改 | 不動 |

**絕不要用不帶範圍的 `firebase deploy` 或 `--only functions`**：從基準版資料夾這樣部署，Firebase 會詢問是否刪除「原始碼裡沒有的函式」，答 yes 會把五個新 callable 刪掉。

**十個函式要一起部署**：新版 Hosting 的新建需求需要 `completeRequestAttachments`、`cancelRequestUpload`、`confirmRequestSubmission`，編輯頁需要 `editRequest`，審核頁需要 `reviewRequest`，預覽需要新版 `previewFile`。缺任何一個：
- 缺 `completeRequestAttachments`：新建需求上傳完成後回填失敗；頁面會呼叫 `cancelRequestUpload` 取消。
- 缺 `cancelRequestUpload`：失敗後無法取消，需求留在「附件未完成」，要靠主控台處理(見回滾章節)。
- 缺 `confirmRequestSubmission`：完成的回應遺失後無法恢復，使用者會看到「無法確認是否已送出」，需到「我的需求」查看。
- 缺 `editRequest`：編輯儲存失敗(`functions/not-found`)。
- 缺 `reviewRequest`：核准與事後編輯回 `functions/not-found`。
- 沒部署新版 `previewFile`：新流程完成的附件預覽/下載被拒。
- 沒部署新版 `cleanupOnDelete` / `cleanupOldAttachments`：需求刪除或結案清理仍用整個資料夾前綴刪除，**繞過保護**，把需人工確認的 `final/` 複本一起刪掉。

### 舊分頁與新版函式

- **基準版(部署前就開著的舊分頁)**：不會呼叫這些 callable，不受影響；它的新建、核准、改附件會被新 Rules 擋下(見「中間狀態」)。
- **新版分頁在 Hosting 被回滾之後仍開著**：它們繼續呼叫這些 callable，只要函式還在就照常運作，所以回滾時不要刪除這五個函式。新建需求在舊 Rules 下會被擋(新分頁多送 `pendingAttachments`)，但回滾**之前**已經建立、還在上傳的需求，仍能透過 `completeRequestAttachments` 完成(Admin SDK 不受 Rules 影響)。
- **Hosting 回滾成舊版之後，新流程完成的附件在舊畫面看不到連結**：舊版前端只認得 `attachments/{id}/{檔名}`，不認得 `final/`；資料與檔案都在，新版畫面回來就看得到。舊畫面也無法刪除這類附件(不會誤刪，只是略過)。
- **函式更新之後才重新整理的分頁**：callable 的名稱與參數保持相容(`requestId`、`attachments: [{name, storagePath}]`、`fields`、`expected/remove/add`、`storagePaths`)，之後只能做向下相容的修改；若將來要改參數，要先讓兩個版本並存。

### 部署期間的暫停範圍與恢復條件(適用整個方案 A)

**從部署 Functions 之前就暫停，到全部驗證完才恢復**，中間不分段放行：

- **暫停範圍**：新提交需求、核准、駁回、改派(事後編輯指派、交期、備註)。四項都暫停，因為 Functions、兩個 Hosting、Rules 是分幾個步驟生效的，每個中間狀態都有一種操作會失敗或寫到不一致的資料(見下面「中間狀態」)。
- **誰確認**：執行人公告並記下暫停時間；主管明確回覆「我與代理人已暫停核准、駁回、改派」。代理人是否有效，看主控台 `settings/reviewDelegation` 的 `loginEmail`、`startsAt`、`expiresAt`，有有效代理人要取得本人確認。沒有主管回覆，不開始部署(步驟 1)。
- **暫停只能靠人工**：系統沒有開關，所以公告後執行人仍要確認 T0 之後沒有新建的需求(主控台 `requests` 依 `createdAt` 排序)。
- **何時才能恢復**：以下**全部成立**，執行人才宣布恢復，主管回覆確認後才恢復核准、駁回、改派，之後才恢復新提交：
  1. `ts-mkd` 與 `transcend-design` 都載入新版 bundle(通過下面「核對兩站都載入新版 bundle」，兩站都要)。
  2. 共用的 Firestore Rules 已生效(步驟 4 的部署輸出成功)。
  3. **驗證舊分頁的寫入會被擋下**：事先(部署前)用測試帳號(planner、主管各一)在瀏覽器開舊版分頁並保持開著，並備好一筆測試用的待審核需求(只供核准被擋的測試，被擋就不會改動它)；Rules 生效後，在**這個舊分頁**嘗試新建需求與核准，兩者都應該出現 permission-denied，且**沒有建立或改動任何需求**(被擋的寫入不會留下資料，事後在主控台確認沒有新文件、測試需求的狀態沒變)。若舊分頁的寫入沒有被擋，代表 Rules 沒有生效或範圍不對，**不要恢復**，進入「回滾」。
  4. 新版分頁走一遍待驗證清單的 1~7 項。
- 任何一項不成立：維持暫停，修正或進入「回滾」；不得先放行其中一種操作。

### 切換順序與各步驟失敗時停在哪裡

為什麼 Rules 放最後：新 Rules 一生效，所有還在跑舊程式的分頁(包含瀏覽器快取的舊首頁、開著的舊分頁)的新建、核准都會被擋。先換 Hosting、最後才封 Rules，可以讓舊分頁盡量晚一點受影響；代價是 Hosting 先生效到 Rules 生效之間，新版頁面新建需求會被擋(新版多送 `pendingAttachments`，舊 Rules 不收)，所以**在部署 Functions 之前就要暫停新提交、核准、駁回、改派**，這段空窗縮到幾分鐘，也避免任何人在中間狀態下操作。

| 步驟 | 指令(都要帶 `--project team-scheduler-dc7ce`) | 失敗時 |
|---|---|---|
| 0. 準備 | 通過 lint、`npm test`、`npm run test:rules`、Functions 測試；**唯讀確認正式環境已部署的 `storage.rules` 符合「附件的版本與寫入權限」的相依前提**(最後的 catch-all 全擋、`attachments` 底下只有單層 match，不符就停，改走 Storage Rules 提案)；`npm run build` **只跑一次**，記下 `dist/index.html` 與 `dist/assets/*.js` 的 SHA-256；公告維護窗口，並依上面「部署期間的暫停範圍與恢復條件」暫停新提交、核准、駁回、改派(主管回覆確認)，事先開好舊版測試分頁；確認部署範圍不含 storage；**停點：已在隔離的測試 Firebase 專案用真實 Cloud Storage 跑完「驗收條件」第 1~3 項與第 7 項，並記錄結果(Emulator 結果不能取代；不得用正式 bucket 通過隔離驗收)**；**核對專案與 bucket(發出任何 Storage 請求前)**：照上面「Storage bucket 的可信設定」確認目標專案在核准表、bucket 是該專案自己的，且沒有任何「設定核對失敗」 | 任何一項失敗(含 Storage 相依前提不成立、真實 Cloud Storage 驗證沒做或沒過)：**停在這裡**，什麼都還沒部署 |
| 1. Functions(十個函式一起) | `npx firebase deploy --only functions:reviewRequest,functions:completeRequestAttachments,functions:cancelRequestUpload,functions:editRequest,functions:confirmRequestSubmission,functions:previewFile,functions:notifyOnAssign,functions:notifyOnReassign,functions:cleanupOnDelete,functions:cleanupOldAttachments --project team-scheduler-dc7ce`；部署後用 `npx firebase functions:list --project team-scheduler-dc7ce`(唯讀)確認十個都在，**而且每個都是這次的新版**(主控台 Functions 頁逐一核對最後部署時間晚於這次部署開始時間；`cleanupOnDelete`、`cleanupOldAttachments`、`previewFile`、`notifyOn*` 是既有函式，「存在」不代表已更新) | **停在這裡**，什麼都不要往下做。新 callable 沒人呼叫；`previewFile` 與 `notifyOn*` 同時接受舊路徑與 `final/` 路徑，舊分頁看不到差異；**只部署成功一部分也一樣停**：缺任何一個，新版 Hosting 就會壞(見上方「函式清單」)，所以十個都確認是新版才能進步驟 2。修好重試或放棄，不需要回滾其他東西 |
| 2. Hosting `ts-mkd` | `npx firebase deploy --only hosting:ts-mkd --project team-scheduler-dc7ce`，之後做下面「核對新版 bundle」 | **停在這裡**，不要部署 Rules、不要動 `transcend-design`。兩站仍是舊版，行為不變；重試即可 |
| 3. Hosting `transcend-design` | `npx firebase deploy --only hosting:transcend-design --project team-scheduler-dc7ce`(同一個 `dist`，不重新 build)，之後同樣核對 | **停在這裡，不要部署 Rules**。此時 `ts-mkd` 是新版、舊 Rules 下新建需求會被擋：優先重試這一步；來不及就把 `ts-mkd` 的 Hosting 回復到上一版，讓兩站回到一致。**任何一站還在舊版時都不能部署 Rules** |
| 4. Firestore Rules | `npx firebase deploy --only firestore:rules --project team-scheduler-dc7ce` | 部署被拒(語法錯誤)時 Rules 維持舊版：兩站是新版、Rules 是舊版，新建需求被擋。立刻修正重試；超過幾分鐘修不好，就依「回滾」把兩站 Hosting 回復到上一版 |
| 5. 驗證 | 兩站首頁與 bundle(下面「核對新版 bundle」)；**上面「驗收條件」七項(複本版本、token、清理待重試、從 Firestore URL 實際下載、通知連結、預覽、清理與編輯移除不繞道)**；**舊版測試分頁的新建與核准被擋下**(Rules 生效後才做；這個行為事先已在隔離環境驗證，見下一節)；用測試帳號走一遍「待驗證清單」的 1~7 項(含附件預覽下載、完成回應遺失的重試、編輯附件) | 驗證失敗：進入「回滾」，先走暫停與檢查 |
| 6. 恢復 | 「部署期間的暫停範圍與恢復條件」四項**全部成立**後，先恢復核准、駁回、改派，再恢復新提交，並通知同仁**強制重新整理(Ctrl+F5)** | — |

`hosting:ts-mkd` 的範圍：Codex 已用 Firebase CLI 15.24.0 與基準版 `firebase.json` 離線確認，篩選結果只有 `ts-mkd`；`hosting:transcend-design` 的寫法同理但尚未驗證。**每一次部署都先看輸出**，確認只列出預期的站台或函式、沒有 storage，不符就中止。

兩站沒有核准前，**不要部署 Rules**。

### 驗收條件(部署後與回滾後都要過)

在測試用的 Firebase 專案(或 Emulator)先走一遍，正式環境只用測試帳號、一筆測試需求：

1. **複本版本**：完成後 `attachments[].storagePath` 是 `final/{opId}-{序號}-{檔名}`，有 `sourcePath`、`generation`；物件的 generation 等於記錄的 `generation`，物件內容的雜湊等於上傳時的。同一次提交重複呼叫完成，文件引用的路徑與 `generation` **完全不變**。
2. **token**：URL 的 `token` 是複本物件上有效的 token；重試(回報已完成)前後 URL 的 token 相同。
3. **從 Firestore URL 實際下載**：把 Firestore 讀出的 `attachments[].url` **原封不動**貼到瀏覽器或 `curl -I`/`curl`：有效 token 回 200 且內容是預期的檔案版本；把 URL 的 token 改成錯誤值或拿掉，要被拒(403)。不能只用 Admin SDK 或主控台依 storagePath 看到檔案就算過。
4. **清理待重試**：沒有「附件未完成」「取消中」的需求；沒有 `pendingAttachments` 大於 0 的需求；文件上沒有殘留的 `pendingFinalCleanup`，若有：`retry: 'auto'` 的確認路徑沒被引用、等下一次成功的操作清掉；`retry: 'manual'` 的**逐筆人工確認**(見「附件鎖與物件版本的狀態與判讀」)，確認前不刪。
5. **通知連結**：發稿與改派通知(測試環境，寄到測試信箱)裡 `final/` 附件的連結是可點的、點得開；信裡沒有「連結無效」。
6. **預覽**：新版畫面對 `final/` 附件的預覽與下載正常；舊附件(舊路徑)照常。
7. **清理與編輯移除不繞道、不降級**：(a) **複製回應帶 generation**：在真實 Cloud Storage 完成一次附件提交成功(代表回應有 `resource.generation`；沒有的話提交會失敗，見上)，且 `attachments[].generation` 等於物件實際的 generation；(b) 取消一筆資料夾裡有未認領 `final/` 物件的測試需求 → 回 `cleanup-manual`、畫面顯示「清理未完成」、物件與需求都還在；(c) 刪除一筆已完成的測試需求 → 第一層與有 generation 的複本被清掉，Cloud Logging 沒有未預期的 WARNING；手動放一個沒有記錄的 `final/` 物件在該資料夾，刪除需求後它**仍在**；(d) `cleanupOnDelete` 與 `cleanupOldAttachments` 部署的是新版(基準版的前綴刪除會把 (b)(c)(f) 的保護物件刪掉)；(e) **編輯移除**：在測試需求編輯移除一個 `final/` 附件 → Storage 實際只刪那個版本(看 Cloud Audit Log 或物件版本，刪除請求帶 `ifGenerationMatch`)，其餘附件的連結仍可下載；把另一筆測試需求的複本換成別的版本後再編輯移除 → 物件保留、文件記 `manual`(`generation-mismatch`)；(f) **結案清理**：讓一筆有兩個附件 A、B 的測試需求 `completedAt` 超過 30 天(測試專案)，讓 B 刪除失敗(例如在測試專案對 B 物件設定 temporary/event-based hold，刪除會被拒；這不是 503，但同屬「刪除失敗」)：執行排程後 **A 的物件與 Firestore 附件紀錄已移除**，**B 的物件與紀錄還在**、原 URL 仍回 200、沒有 `attachmentsPurgedAt`；恢復後重跑，只處理 B，清空並標記；再重跑不送刪除。B 缺 generation 或有 `manual` 記錄時同樣只保留 B。再補兩筆嚴格驗證的測試需求：(i) **URL 與 `storagePath` 指向兩個都存在的不同物件**；(ii) **舊附件只有 URL、URL 指向其他 bucket，而本專案 bucket 有同路徑物件**(測試專案；不要連線到那個其他 bucket)。兩者排程首次與重跑都**不得對受保護的物件送出刪除請求**(Cloud Audit Log)，原紀錄與 URL 不變、`attachmentPurgeReview` 一筆(`detail` 分別是 `url-storagepath-mismatch`、`bucket-mismatch`)、沒有 `attachmentsPurgedAt`，同筆合法附件仍被清掉。再補一筆「舊附件檔名超過 200 字、物件確實存在、有有效下載 token」的測試需求：排程前原 URL 回 200；排程後(**以及故障解除後重跑至少兩次**)該物件**仍在**、**沒有對它送出任何刪除請求**(看 Cloud Audit Log)、原 URL **仍回 200 且內容不變**、**原紀錄不變**、文件有 `attachmentPurgeReview`(`unresolved-attachment-path`)且始終只有一筆、**沒有 `attachmentsPurgedAt`**；同筆的正常附件(`final/`)首次就被帶原 generation 清掉並只移除自己的紀錄。(g) **人工確認優先於 `auto`**：讓一個 `final/` 路徑同時有「待人工確認的附件紀錄」(例如 URL 指向其他 bucket、或 URL 與 `storagePath` 不一致)與「帶正確 generation 的 `auto` 待清理記錄」，排程首次與重跑都對該路徑 **0 次刪除請求**(Cloud Audit Log)，物件、原附件紀錄、`auto` 記錄都不變，`attachmentPurgeReview` 一筆，沒有 `attachmentsPurgedAt`；同筆無衝突的正常附件仍被清掉。(h) **設定核對**：目標測試專案的 Cloud Logging 沒有「Storage 設定核對失敗」，附件 URL 的 bucket 就是該專案自己的 bucket；執行隔離驗收的機器上，`FIREBASE_CONFIG`(不論是內嵌 JSON 或檔案路徑)必須指向該隔離專案與它自己的 bucket——指向正式專案、正式 bucket、讀不到、格式錯誤或與其他環境變數衝突時**停止，不用 demo 值或其他設定掩蓋**。(i) **需求刪除觸發器保留待確認物件**：在測試專案刪除一筆「同一個 `final/` 路徑同時有待人工確認附件與 generation 相符的 `auto` 記錄」的需求(文件刪除前快照有這兩者)，觸發器首次與重送(同一事件再跑一次)對該路徑都是 **0 次刪除請求**(Cloud Audit Log)，物件內容與版本不變，Cloud Logging 有 WARNING(只含需求 ID、路徑、原因，沒有 token 或下載 URL)，需求文件沒有被重建；同筆無衝突的正常附件被清掉。

這些在 Emulator 已有自動化測試(見下方各項的測試位置與限制)；**真實 Cloud Storage 只在測試專案驗證過一部分(見「隔離雲端測試專案的驗收前提與目前狀態」)，其餘沒有驗證過**，所以第 1~3 項與第 7 項**必須**在隔離的測試專案用真實 Cloud Storage 實際跑一次，這是**正式部署前的停點**，Emulator 結果不能取代。

### 舊分頁的寫入阻擋：先在隔離環境驗證，再上正式

正式環境「驗證舊分頁被擋」是最後一道確認，**不是第一次驗證**。第一次驗證要在不碰正式資料的隔離環境做：

- **已做(程式層，Emulator)**：`test/rules/firestore.rules.test.js` 的「舊版頁面(215681d)的寫入在新規則下的行為」，payload 逐字取自 215681d 的原始碼：舊頁面新建(11 個欄位)被擋且不留文件；舊頁面核准(manager、有效代理人)與事後編輯被擋；駁回、提交人編輯、部署當下已建立的舊流程需求寫回附件不受影響；新流程鎖住的需求，舊頁面的駁回、編輯、刪除也被擋。`npm run test:rules` 會跑。
- **未做(瀏覽器層)**：用 `ts-wt-baseline`(215681d)build 出來的舊版頁面，連到本機 Firebase Emulator(套用新 Rules)實際操作。需要 Emulator 版的登入(Auth Emulator)與測試帳號，這邊沒有做；建議在部署前補做，並把結果記在這份文件。
- **正式環境**：步驟 5 的舊分頁測試只用測試帳號、一筆測試用的待審核需求，被擋的寫入不會留下資料。

### Rules 與 Hosting 先後生效的中間狀態

| 組合 | 發生的事 |
|---|---|
| 新規則 + **舊分頁**(沒重新整理，或瀏覽器還在用快取的舊首頁) | 新建需求：被擋(舊分頁送 11 個欄位，規則要 12 個)，畫面顯示「送出失敗：permission-denied」，**不會留下任何資料**。主管/代理人核准、事後編輯：被擋(permission-denied)，需求狀態不變。這是設計上的結果：舊的直接寫入路徑必須封掉。 |
| 新規則 + 舊分頁，**仍可用** | 駁回(附件已存好的需求)、提交人編輯待審核需求、設計師推進狀態、planner 結案、主管標星號。 |
| 新規則 + 舊分頁，**部署當下已在進行**的送出 | 舊分頁在部署前已建立好需求(沒有 `pendingAttachments`)，之後上傳完成寫回附件：新規則把沒有這個欄位的需求視為已完成，**寫回成功**。 |
| 新分頁 + **舊規則**(Hosting 已生效、Rules 還沒) | 新建需求：被擋(新分頁多送 `pendingAttachments`，舊規則只收 11 個欄位)。核准走 callable，Functions 已部署就可用。這是步驟 2~4 之間的空窗。 |
| 新分頁 + 沒有 callable(Hosting 先於 Functions) | 核准與事後編輯：`functions/not-found`。所以 Functions 一定第一個。 |

### 舊分頁遇到時怎麼恢復

- **新建需求被擋(permission-denied)**：沒有建立任何東西。表單內容在頁面上還在，**先把「說明」等長文字複製起來**，重新整理後再貼回去重送。
- **核准/事後編輯被擋**：需求狀態沒變，重新整理後再按一次。
- 其他「仍可用」的操作不需要做任何事。
- 若有人一直看到 permission-denied，請對方強制重新整理(Ctrl+F5)。`/` 目前有 1 小時快取，見下一章「舊版首頁與分頁」。
- 目前沒有版本偵測或「請重新整理」的提示，畫面只會顯示 permission-denied，這點在下面的待驗證清單裡。

## 舊版首頁與分頁：快取設定與新版核對

### 現況(Codex 與我分別唯讀確認：兩站的 `/` 都回 `Cache-Control: max-age=3600`)

| 請求 | 目前的回應 | 原因 |
|---|---|---|
| `/index.html` | `no-cache, no-store, must-revalidate` | `firebase.json` 的 headers 有 `source: "/index.html"` |
| `/`(網址列、通知信連結) | `max-age=3600` | 沒有任何 headers 規則比對到 `/`(rewrite `**` → `/index.html` 不會讓它套用 `/index.html` 的 headers)，用 Firebase Hosting 預設值 |
| `assets/*.js`、`*.css` | `public, max-age=31536000, immutable` | 檔名帶雜湊，正確 |

這個專案用 `HashRouter`(`#/路徑`)，網址的路徑部分永遠是 `/`，所以**真正的入口就是 `/`**，沒有 `/request/new` 之類的深層路徑要處理。

### 修法(本輪只列出差異，**沒有修改 `firebase.json`**；要做的話是一個新的 commit，需要重新審查)

`firebase.json` 的 `hosting` 陣列有兩個站台，內容相同，**兩個站台各自都要加**。在每個站台的 `headers` 陣列加一筆：

```diff
       "headers": [
+        {
+          "source": "/",
+          "headers": [{ "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }]
+        },
         {
           "source": "/index.html",
           "headers": [{ "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }]
         },
```

兩個站台都改，缺一個就是那個站台仍會快取 `/`。要分兩次部署(`hosting:ts-mkd`、`hosting:transcend-design`)才會都生效。

### 既有瀏覽器快取與開著的分頁

- 修法只影響「之後」的請求。**已經快取了 `/` 的瀏覽器，會繼續使用快取最多 1 小時**(從它上次下載首頁算起)，這段時間內重新整理(F5)仍可能拿到舊首頁；強制重新整理(Ctrl+F5)才會略過快取。
- **開著的舊分頁不會自己換新版**：應用沒有版本偵測，舊分頁會一直跑舊程式，直到使用者重新整理。
- 建議把「修法」**提早至少 1 小時**單獨部署(舊 bundle + 新 headers，不影響行為)，這樣到維護窗口時，大多數瀏覽器的 `/` 快取已經過期，會直接重新取得首頁。
- 不論有沒有修，維護窗口結束時都要通知同仁強制重新整理，並預期一小時內仍可能有人遇到舊版。

### 核對兩站都載入新版 bundle

部署後(以及修法部署後)對兩個站台各做一次，**用沒開過的瀏覽器分頁或 curl，不要用開著的舊分頁**。`$dist` 是步驟 0 build 出來的 `dist` 資料夾：

```powershell
$dist = 'C:\Users\ai_mkd\Desktop\TS-MKD\ts-wt-request-flow\dist'
$localIndex = Get-Content "$dist\index.html" -Raw
$bundle = [regex]::Match($localIndex, 'assets/index-[A-Za-z0-9_-]+\.js').Value
$localHash = (Get-FileHash "$dist\$bundle" -Algorithm SHA256).Hash
foreach ($site in 'ts-mkd', 'transcend-design') {
  "== $site"
  # 1. 首頁(/)與 /index.html 引用的 bundle 檔名必須等於本機 dist 的檔名
  foreach ($p in '/', '/index.html') {
    $html = (Invoke-WebRequest -UseBasicParsing "https://$site.web.app$p").Content
    $served = [regex]::Match($html, 'assets/index-[A-Za-z0-9_-]+\.js').Value
    "{0,-12} 引用 {1}  {2}" -f $p, $served, $(if ($served -eq $bundle) { 'OK' } else { '不符！' })
  }
  # 2. bundle 內容的 SHA-256 必須等於本機
  $tmp = New-TemporaryFile
  Invoke-WebRequest -UseBasicParsing "https://$site.web.app/$bundle" -OutFile $tmp
  $h = (Get-FileHash $tmp -Algorithm SHA256).Hash
  "bundle SHA-256  {0}" -f $(if ($h -eq $localHash) { 'OK' } else { '不符！' })
  # 3. 新流程的標記：pendingAttachments、reviewRequest 都要出現
  $txt = Get-Content $tmp -Raw
  "pendingAttachments: {0}  reviewRequest: {1}" -f ([regex]::Matches($txt, 'pendingAttachments').Count), ([regex]::Matches($txt, 'reviewRequest').Count)
  # 4. 快取標頭(修法部署後 / 應為 no-cache)
  foreach ($p in '/', '/index.html') {
    "{0,-12} Cache-Control: {1}" -f $p, (Invoke-WebRequest -UseBasicParsing -Method Head "https://$site.web.app$p").Headers['Cache-Control']
  }
}
```

通過標準：兩站的 `/` 與 `/index.html` 都引用同一個 bundle 檔名、bundle 雜湊都等於本機、兩個標記字串都大於 0。兩站的 `index.html` ETag 也應相同。修法部署後，`/` 的 Cache-Control 應是 `no-cache, no-store, must-revalidate`。**任何一項不符：不要部署 Rules**(在 Rules 之前)，或進入回滾(在 Rules 之後)。

此指令集只對公開網址做 GET/HEAD，不登入、不寫入。**已對目前(舊版)的兩個站台實跑過一次**，結果符合預期：兩站的 `/` 與 `/index.html` 都引用舊的 `index-bFfQM9Wd.js`(與本機分支 build 的 `index-D7NcyCxB.js` 不符)、bundle 雜湊不符、兩個標記字串都是 0、`/` 是 `max-age=3600`、`/index.html` 是 no-cache。也就是說腳本本身可用；部署後的「通過」結果尚未出現過。

## 回滾

### 原則

Rules 與 Hosting 要成對退回，只退一邊會落入上表的不相容組合；**兩個站台(`ts-mkd`、`transcend-design`，凡是部署過的都算)都要退**。**五個新 callable 與新版 `previewFile`、`notifyOnAssign`、`notifyOnReassign`、`cleanupOnDelete`、`cleanupOldAttachments` 都要保留**(見上方「函式清單」)：callable 沒人呼叫就沒作用，退回後仍開著的新版分頁要靠它們完成、取消、編輯；已完成的 `final/` 附件要靠新版 `previewFile` 才預覽得了，要靠新版通知函式，信裡的附件連結才不會變成「連結無效」；要靠新版兩個清理函式，需求刪除與結案清理才不會用前綴刪除繞過保護(退回基準版就會把需人工確認的複本一起刪掉)。**Storage Rules 這輪沒有部署，回滾也不需要動它。**

### 回滾影響：含 `final/` 附件的待審核需求無法用舊版編輯

回滾到 `215681d` 的 Hosting 與 Firestore Rules 後：

- **`attachments` 含 `final/` 路徑的待審核需求，舊版畫面無法編輯。** 舊 Rules 的「提交人編輯待審核需求」規則，會對**寫入後的整份附件清單**重新驗證，而且只接受三段式路徑 `attachments/{requestId}/{檔名}`；清單裡只要有一個 `attachments/{id}/final/...` 四段式路徑，整筆更新就被拒(`permission-denied`)。**即使只改說明、附件完全沒動也一樣**；清單裡混有舊路徑附件的需求，舊路徑那幾個也跟著不能編輯。
- 已用基準版 Rules 的原樣複本在本機 Emulator 驗證(`test/rules/rollback-baseline-rules.test.js`)：全是舊路徑的需求可編輯(對照組)；含 `final/` 的需求只改說明、改其他欄位、把附件原封不動寫回去都被拒；混合清單也被拒。**這是回滾後舊 Rules 的行為，不是新版的錯誤**，沒辦法在不改 Rules 的前提下消除。
- 這些需求的**資料與檔案完整保留**，仍可預覽與下載(靠保留的新版 `previewFile`)，通知信連結仍有效(靠保留的新版 `notifyOnAssign`、`notifyOnReassign`)。**請保留原資料，等恢復相容版本(新版 Rules 與 Hosting)後再編輯**：
  - 不要在主控台把 `attachments` 的路徑改成三段式或改別的欄位來「繞過」(會讓清單引用不存在的檔案)；
  - 不要刪掉重建需求(附件會重傳、舊連結失效)；
  - 通知提交人與主管：這類需求在回滾期間暫時不能改內容；要改的先登記，恢復後再改。
- 這一項只驗證了「提交人編輯」。其他寫入(核准、駁回、設計師推進狀態、結案)在舊 Rules 下對含 `final/` 附件的需求是否被擋，**沒有逐一驗證**，列在下面「回滾驗收清單」要一併測。

### 為什麼回滾前要先處理「未完成附件」的需求

新流程建立的需求在附件存好之前 `pendingAttachments > 0`，這個鎖由**新 Rules 與新 callable** 執行。舊 Rules 與舊分頁完全不認得這個欄位：

- 退回後，鎖住的需求(`pendingAttachments > 0`、`attachments` 是空的)**會立刻變成可以被舊分頁核准或駁回**，半成品(沒有附件)就會進入可審核狀態，包括「取消中」(已有 `cancelRequestedAt`)的需求。
- 取消流程在最後刪除文件之前會再確認狀態仍是「待審核且取消中」；如果退回期間這筆被舊分頁核准了，取消**不會刪除**它，回報 `state-changed`，文件保留給人工處理。
- 在新版分頁上傳中的需求，回滾**不會**讓完成回填失敗(完成走 callable，不受 Rules 影響)；它會在上傳完成後照常解鎖。所以「完成進行中」的需求不需要處理，等它完成即可。
- 舊 Rules 允許客戶端直接寫附件清單，所以退回後舊分頁又可以寫入未經後端驗證的附件(回到修正前的行為)；新流程完成的附件(複本在 `final/`)則完整保留、仍可預覽(只要新版 `previewFile` 還在)，只是舊畫面看不到連結，而且含 `final/` 附件的待審核需求**舊畫面無法編輯**(見上一節「回滾影響」)。

### 附件鎖與物件版本的狀態與判讀(主控台的 `requests` 文件欄位與 Storage 資料夾 `attachments/{id}/`)

| 狀態 | 欄位 / 物件特徵 | 意義 | 回滾前怎麼處理 |
|---|---|---|---|
| 沒有鎖 | 沒有 `pendingAttachments`，或值是 `0` | 舊資料，或附件已由後端驗證並寫入 | 不用處理 |
| 上傳中 | `pendingAttachments` 是 1~10 的整數，沒有 `cancelRequestedAt`；資料夾裡只有客戶端上傳的原檔(`attachments/{id}/{檔名}`)，沒有 `final/` | 提交人正在上傳，或已中斷 | 等它完成(欄位變 0)；或確認中斷後走取消流程。**不要**把 `pendingAttachments` 改成 0 |
| 完成進行中 | 同「上傳中」，但資料夾裡已出現 `final/{opId}-…` 的複本(路徑含這次操作的隨機 `opId`) | 後端正在複製、寫入(callable 逾時上限 120 秒) | 暫停後等 3 分鐘再查；變成 0 就是完成了。仍沒變而且提交人確認頁面已關閉，才當成「上傳中」處理(取消會保留這次尚未記錄的複本並回報「清理未完成」，等完成那一邊自己清掉後再取消一次；見「清理入口與人工清理步驟」) |
| 完成：附件引用 `final/` 複本 | `pendingAttachments` 是 0，`attachments[].storagePath` 是 `attachments/{id}/final/{opId}-{序號}-{檔名}`，有 `sourcePath`、`generation`，文件有 `attachmentsCompletedAt`；每個引用的複本物件都存在，物件的 generation 等於記錄的 `generation`，URL 的 token 是物件上有效的 token | 後端驗證過的版本；客戶端與其他後端操作都改不到 | 不用處理。**不要刪除 `final/` 底下被引用的物件、不要手動改 token** |
| 完成但複本缺檔 | 附件引用的 `final/` 物件不存在 | 理論上不會發生(客戶端不能刪)；可能是人工在主控台刪了 | 通知工程人員；不要手動改 `attachments` |
| 有待清理複本(`retry: 'auto'`) | 文件有 `pendingFinalCleanup`，該筆 `retry` 是 `auto`、有 `generation`；`final/` 物件沒被 `attachments[]` 引用 | 某次失敗的完成/編輯，確定是它建立的複本，但提交結果待確認或刪除暫時失敗，保留了它 | **可自動重試**(`reason` 含 `removed-by-edit`：編輯移除的舊附件)：下一次成功的完成/編輯會用記錄的 generation 清掉。**不要手動刪、不要改 `pendingFinalCleanup`**；急著回滾時，取消該需求(後端清整個資料夾)或由工程人員以記錄的 generation 逐一確認後處理 |
| 有待清理複本(`retry: 'manual'`) | 該筆 `retry` 是 `manual`(`reason`：`copy-rejected`、`copy-outcome-unknown`、`copy-generation-missing`、`generation-mismatch`、`removed-no-generation`)，常沒有 `generation`；路徑上的物件不一定是這次建立的 | 複製被拒、結果不明、沒有 generation、刪除時版本對不上，或編輯移除的舊附件紀錄沒有可信 generation | **需人工確認，自動清理絕不碰**：由工程人員先確認該路徑沒被 `attachments[].storagePath` 引用，再查物件的建立時間與 generation，判斷是誰建立的；確認是孤兒才以**該物件目前確切的 generation**帶前置條件刪除。**被引用的絕不刪、不改 token**。判斷不了就留著(沒人引用的孤兒不影響任何功能) |
| 完成後殘留原檔 | 資料夾裡除了被引用的 `final/` 複本，還有同名的客戶端原檔 | 完成時刪原檔失敗(盡力而為)，沒人引用 | 不影響任何人，可以日後清理；清理前確認它不在 `attachments[].storagePath` 裡 |
| 取消進行中 | 有 `cancelRequestedAt`，近 3 分鐘內 | 後端正在清理，結束後文件會消失 | 等 3 分鐘，文件消失就完成了 |
| 清理失敗(取消中) | 有 `cancelRequestedAt`，超過 3 分鐘仍在；通常有 `cleanupAttempts`、`cleanupFailedPaths` | 檔案沒清乾淨，系統保留文件等重試 | `cleanupFailedPaths` 有值(暫時性失敗)：請提交人按「重試清理並取消」，只會清第一層原檔與有可信 generation 的複本。**`cleanupProtectedPaths` 有值(畫面顯示「清理未完成」)**：有 `final/` 複本需人工確認，重試不會自己好；**不要**在主控台刪整個 `attachments/{id}/` 資料夾或前綴，照「清理入口與人工清理步驟」逐一處理。**不要**改旗標 |
| 狀態異常 | `pendingAttachments` 是 `null`、字串、布林、負數、小數或超過 10 | 資料被改壞 | 審核、完成、取消、編輯全都不放行；由工程人員處理，不要手動改成 0 |

### 清理入口與人工清理步驟

**所有會動到整個 `attachments/{id}/` 的入口**(Functions 與前端程式裡只有這四個，已逐一搜尋確認；客戶端的 `deleteObject` 只能刪第一層檔案，Storage Rules 擋 `final/`。手動執行的 `scripts/test_storage.mjs` 只刪 `attachments/__test__/`，不屬於任何需求)：

| 入口 | 刪什麼 | 一律保留什麼 |
|---|---|---|
| 取消(`cancelRequestUpload`) | 第一層原檔；`final/` 只刪「取得取消權之後讀到的文件」裡 `auto` 且有 generation 的記錄(帶 generation)。取消權已取得，之後的完成一定被拒，所以這些複本不可能再被發布 | `manual`、沒有記錄、沒有 generation、版本對不上、路徑不認得的 `final/` |
| 需求刪除(`cleanupOnDelete`) | 第一層檔案；`final/` 只刪「刪除前的文件快照」裡通過嚴格驗證、有 generation 的附件與 `auto` 記錄(帶 generation)。**先從刪除前快照建立保護清單**(沿用結案排程與 sweep 的邏輯)：快照裡通不過驗證(待人工確認)的附件牽涉的候選路徑，**優先於同路徑的 `auto` 或其他版本紀錄，即使 generation 正確，首次執行、事件重送、重跑都不送刪除請求**；候選路徑只阻止刪除、不授權刪除；有待確認附件時第一層只刪被可解析附件對應到的。可重跑：物件已不在視為完成 | 同上；文件已不在，**不重建它來存記錄**，改寫結構化 Cloud Logging(WARNING「附件資料夾裡有受保護、沒有刪除的物件」，只含需求 ID、保留的物件路徑與原因，**不記錄下載 token 或完整下載 URL**) |
| 結案後 30 天清理(`cleanupOldAttachments`) | 同需求刪除，但**逐一處理每個附件**：`final/` 只用附件紀錄上的可信 generation 帶 `ifGenerationMatch` 刪除，不用 list/stat 的目前版本補填，也不無條件刪除。每個附件的結果：**已確認刪除**，或**清理開始前就確認不存在**(重跑時「檔案已刪、Firestore 還沒更新」就是這種)→ 可以移除該附件紀錄；**刪除失敗(如 503)、結果不明、版本不符(412)、`manual` 保護(附件紀錄有 generation 也一樣受保護)、沒有可信 generation** → 該物件與原紀錄、連結都保留，不會被無條件刪除。然後在**交易**裡把結果合併回目前的附件清單：只移除「已處理、而且目前紀錄仍和清理用的快照一致(路徑、generation、url、名稱)」的項目，清理期間並行新增或替換的附件、沒處理成功的附件原樣保留，不用舊快照整份覆蓋。**結案清理與預覽共用同一套嚴格驗證**(`functions/attachmentPaths.js` 的 `resolveAttachmentPath`，從 `index.js` 原樣搬出、`previewFile`、通知信都用它，沒有另一套規則)：URL 必須是 HTTPS、受信任的 Storage 主機、**本專案的 bucket**，解出的路徑必須屬於這筆需求(精確的 `attachments/{id}/{檔名}` 或 `final/` 格式)，附件若有 `storagePath` 必須與 URL 解出的路徑**完全一致**；沒有 `storagePath` 的合法舊附件仍可用通過驗證的 URL 路徑。**分類、刪除授權、被引用判斷、`final/` 的 generation 證據、結果回寫全部用同一份驗證結果**，不會先通過嚴格分類、後面又由寬鬆解析把可疑物件放回刪除清單；未通過驗證的 `final/` 紀錄與它的 generation 不能當刪除依據。**通不過驗證的附件**(舊檔名超過現行 200 字長度限制、**URL 與 `storagePath` 指向不同物件**、**URL 指向其他 bucket**、網址解不出屬於這筆需求的路徑、沒有 URL 等)**不放進已處理**——**無法解析路徑不等於物件不存在**：它的物件可能仍在、也可能刪除失敗，所以原附件紀錄與 URL 原封不動保留，並記在文件的 `attachmentPurgeReview`(`reason: "unresolved-attachment-path"`，`detail` 標明原因：`url-storagepath-mismatch`、`bucket-mismatch`、`untrusted-url-host`、`invalid-url`、`path-not-for-request`；只複製紀錄上的原值 `name`、`storagePath`、`generation`、`url`；以內容去重，重跑不累積；對應的附件已不在清單裡就自動移除)。**不猜測路徑或 generation，也不用不可信的 URL 組出刪除目標；這份紀錄不是任何自動刪除的依據。** **人工確認優先於 `auto`**：排程在決定哪些物件可刪之前，先用待確認附件紀錄辨認出的**候選路徑**(紀錄上的 `storagePath`，以及網址 `/o/` 後面的路徑，不限 bucket、不驗證)建立**保護清單**；候選路徑**只能用來保護，不能變成刪除依據**。保護清單上的路徑，**即使同一路徑有帶可信且相符 generation 的 `auto` 待清理記錄，也不送刪除請求**；物件、原附件紀錄、`auto` 記錄都原樣保留，`attachmentPurgeReview` 不重複，不設定 `attachmentsPurgedAt`。後續 `auto` 重試入口(完成/編輯後的 sweep)遵守同一保護：附件裡有通不過驗證的紀錄時，它牽涉的路徑 `auto` 記錄不執行。與歸屬衝突無關的正常附件仍逐檔清理，`final/` 仍帶原 generation 與 `ifGenerationMatch`。 只要還有這類附件，整筆就**不會**設定 `attachmentsPurgedAt`、不回報清理完成。**先分類、再刪除**：結案排程在送出任何刪除請求之前，先把附件紀錄分成「路徑可安全解析」與「無法解析」。只要有無法解析的附件，第一層物件(`attachments/{id}/{檔名}`)**只刪「被可解析的附件紀錄對應到」的**；其餘第一層物件——包含無法確認歸屬的舊檔(它可能正是那筆無法解析紀錄的物件)——**一律不送刪除請求**，首次、重跑、故障解除之後都一樣；不靠猜測路徑、URL 或目前的 generation 決定可刪。沒有無法解析的附件時維持既有行為(第一層暫存原檔照路徑清)。**這個行為只限結案排程**；上傳取消、編輯移除、需求刪除觸發器不變。**清單因此清空才設定 `attachmentsPurgedAt`**；只清了一部分就不設定，畫面上不會留下指向已刪物件的失效連結，其餘附件下次排程再處理。重跑安全：已刪的物件不再送刪除，也不會刪到新版或其他附件 | 仍被引用而保留的物件(引用本身就是保護，不另記待清理)；**沒被引用**的孤兒 `final/`(沒有可信版本)保留並記為 `manual`(`unrecorded-final`)，不影響附件紀錄，也不會被誤判成仍被引用 |
| 編輯移除 `final/` 附件(`editRequest`) | 交易成功後，對「舊附件紀錄」上有可信 generation 的物件帶 generation 刪除(經 `auto` 記錄與 sweep) | 沒有可信 generation、版本不符、已有 `manual` 記錄的物件 |
| 失敗收尾與 sweep(完成/編輯) | 只刪「這次操作自己建立、未發布、有 generation」的複本；sweep 只重試 `auto` | `manual`、舊格式、沒有 generation |

**取消保留需求的條件**：取消的清理做完後，資料夾裡仍有 `final/` 物件(或其他不認得的路徑)，或文件上仍有待清理記錄，需求就**保留**(狀態維持「取消中」)，後端回 `cleanup-manual`：記在 `cleanupProtectedPaths` 與 `pendingFinalCleanup`(沒有記錄的補一筆 `manual`，原因 `unrecorded-final`)，前端顯示「清理未完成」，**不回報已取消、不刪需求、不另建一筆**(下一次送出會先處理這筆，仍卡著就停下來)。暫時性刪除失敗則回 `cleanup-incomplete`(重試即可)。刪除需求之前會在交易裡再確認文件上沒有待清理記錄，所以取消、記錄待清理、刪除需求交錯時，記錄與保護不會消失。若清理期間複製剛寫出的複本被取消看到(完成那一邊還沒記錄)，取消會保留它、回報「清理未完成」；完成被拒後會用自己記錄的 generation 清掉自己的複本，**再按一次取消**即可(物件已不在的待查記錄會自動移除)。

**人工清理步驟**(由工程人員做，提交人與主管不要自己刪)：
1. 在主控台打開該需求文件，記下 `cleanupProtectedPaths` 與 `pendingFinalCleanup`(每筆的 `path`、`generation`、`retry`、`reason`)。取消中的需求 `attachments` 一定是空的，所以這些物件都沒被引用；仍要確認 `path` 不在 `attachments[].storagePath` 裡。
2. 在 Storage 主控台只檢視**那一個物件**：建立時間、大小、內容、目前的 generation。`reason` 是 `copy-rejected`(412)時，路徑上的物件可能不是這次建立的(別人的物件)，**不要刪**，先查是誰的；`copy-outcome-unknown` / `copy-generation-missing` 時，物件可能是這次複製出來的孤兒，比對大小、內容與來源原檔(已被取消清掉時以提交人重新上傳的為準)；`generation-mismatch` 時它已被換成別的版本，一律先查清楚。
3. **確認是沒人引用的孤兒才刪，只刪那一個物件版本**(Storage 主控台刪除單一物件；不要刪資料夾、不要用前綴或萬用字元)。判斷不了就**留著**：沒人引用的孤兒不影響任何功能，只是佔空間。
4. 處理完請提交人(或主管)按「重試清理並取消」：物件已不在的待查記錄會自動移除，需求隨後被刪除。**不要**手動改 `pendingFinalCleanup`、`cleanupProtectedPaths` 或任何旗標。
5. **需求文件已被刪除之後留下的 `final/` 物件**(`cleanupOnDelete` 保留的，或取消刪除需求之後才被完成那一邊寫出而清不掉的)：在 Cloud Logging 搜尋上面的 WARNING 取得路徑；或在 Storage 主控台瀏覽 `attachments/{已刪除的 id}/final/`，確認 Firestore 沒有 `requests/{id}` 後，照第 2、3 步逐一檢視、只刪確認是孤兒的單一物件。沒有文件就沒有任何記錄可依據，**舊資料或無法判定的一律保留**，不急著處理。

### 無法解析路徑的附件(結案清理的人工確認)

**怎麼找到待確認的紀錄**：(1) 在 Firestore 主控台打開 `status = completed` 的需求，看有沒有 `attachmentPurgeReview` 欄位(每筆 `{ reason, name, storagePath, generation, url }`，是附件紀錄上的原值)；(2) Cloud Logging 搜尋 WARNING「結案附件只清理了一部分」，其中 `unresolvedAttachmentPaths` 是筆數，`id` 是需求 id。

**需求被刪除之後**(`cleanupOnDelete`)同樣適用：快照裡有待確認附件時，它牽涉的路徑上的物件會被保留(Cloud Logging 的 WARNING 列出路徑與原因 `attachment-conflict`)，**觸發器重送或重跑都不會刪**；因為文件已不在，沒有 `attachmentPurgeReview` 可查，請用 Cloud Logging 的 WARNING 找路徑，處理方式同下面的人工確認步驟(只刪確認屬於該需求、確認是孤兒的單一物件，判斷不了就保留)。

**這兩種情況都必須保留原檔與紀錄、不得發出刪除請求**：(1) **URL 與 `storagePath` 指向不同物件**(兩個候選物件都保留；不任選其一來刪)；(2) **只有 URL、且 URL 指向其他 bucket**(不會只憑 URL 裡的路徑刪掉本專案 bucket 的同路徑物件，也不會連線到 URL 指向的 bucket)。

**人工確認前不得**：改寫原 URL、猜測或「修正」路徑、用 URL 組出路徑去刪、整批刪除 `attachments/{id}/` 或用前綴/萬用字元刪、手動改 `attachmentPurgeReview` 或 `attachmentsPurgedAt`。排程**不會**自動刪除這些待確認的物件(即使之前的刪除失敗已解除)，原下載 URL 在人工確認完成前一直可用。

**處理步驟(工程人員)**：
1. 看 `attachmentPurgeReview` 的 `detail` 判斷原因，對照該筆的 `storagePath`/`url` 與 Storage 主控台 `attachments/{id}/` 的實際物件(原因通常是舊檔名超過現行 200 字限制，或舊資料沒有可解析的路徑)。
2. 確認物件確實屬於這筆需求、是結案超過 30 天該清的檔案後，**只刪那一個物件**(Storage 主控台刪除單一物件)；判斷不了就**保留**，不影響任何功能。
3. 物件確認不在了(或決定不再保留)之後，才由工程人員在 Firestore 主控台把那一筆附件從 `attachments` 移除；之後排程重跑會移除對應的 `attachmentPurgeReview` 並可標記已清理(清單已空的需求不會再被排程處理，遺留的 `attachmentPurgeReview` 只是追查用途，可忽略)。

### 角色

- **執行人**：做回滾的人(你或你指定的人)。負責宣布暫停、記錄時間、查詢、清理、宣布恢復。
- **主管**：負責確認「主管與代理人都已暫停核准、駁回、改派」。代理人是否仍有效，看主控台 `settings/reviewDelegation` 的 `loginEmail` 與 `expiresAt`；有有效代理人時，主管要一併通知對方。

系統沒有「暫停提交」或「暫停審核」的開關，**暫停只能靠人工通知與確認**，不能保證。這也是為什麼清理前還要做下面「確認上傳已停止」。

### 回滾前的步驟(在 Firestore 主控台操作)

1. **暫停(執行人負責確認，不是只有公告)**：
   1. 執行人公告「從現在起暫停提交需求，也暫停核准、駁回、改派，等通知恢復」，記下**暫停時間 T0**。
   2. **新提交已暫停**：執行人要實際確認，不能只靠公告。做法：主控台 `requests` 依 `createdAt` 由新到舊排序，T0 之後沒有新建的需求；並向常用的提交人(planner / requester)逐一取得「已暫停、沒有開著送出頁面」的回覆。無法取得回覆的人，視為**仍可能在提交**。
   3. **主管與代理人已暫停核准、駁回、改派**：主管在群組明確回覆「我與代理人已暫停核准、駁回、改派」。代理人是否有效，由執行人看主控台 `settings/reviewDelegation` 的 `loginEmail`、`startsAt`、`expiresAt`，有有效代理人就要求主管轉達並取得代理人本人的確認。
   4. **三項都確認，才進入第 2 步**。任何一項沒確認，不查清單、不清理、不回滾。
2. **等待至少 10 分鐘，而且至少 3 分鐘沒有新的上傳或取消動作**(callable 逾時上限是 120 秒)，讓暫停前才開始的上傳、完成、取消有時間結束。
3. **查詢**：主控台 Firestore → `requests` → 篩選 `pendingAttachments` **大於** `0`(單一欄位範圍篩選，不需要新增索引)，記錄每筆的文件 id、`submittedBy`、`createdAt`、`status`、有沒有 `cancelRequestedAt`、`cleanupFailedPaths`。另外篩選 `pendingAttachments` **小於** `0`，看有沒有負數的異常資料(其他異常值型別的檢查要看文件，主控台篩選不會列出非數字的值；建立時規則限制它必須是 0~10 的整數，所以只有被人工改過才會出現)。
4. **沒有任何結果**：進入「回滾步驟」。
5. **有結果時，逐筆對照上面的「附件鎖的狀態與判讀」表處理**。下面兩個訊號只是**輔助**，不能單獨當作「上傳已停止」的證據：
   - 建立超過 10 分鐘：只代表「可能」是卡住的。
   - Storage 資料夾 `attachments/{文件 id}/` 在 1 分鐘內物件數量沒有增加：只代表「這一分鐘沒有新檔案」。大檔案上傳中、網路慢時，物件在完成前不會出現。
   1. **判斷這次上傳是否已停止**：以提交人的確認為準(已通知該提交人，對方確認沒有開著送出需求的頁面，或已關閉)，再參考上面兩個輔助訊號。
   2. **無法確認這次上傳已停止**(提交人聯絡不上、不確定頁面是否還開著、其他任何疑慮)：**這筆不要處理**，暫停回滾，改日或等提交人回覆。
   3. **確認已停止後，清理前重新核對**：重新開啟該文件(不要用先前查詢的畫面)，確認**仍然**是 `status = pending`、`pendingAttachments > 0`、`attachments` 是空陣列。任何一項不符(代表上傳其實完成了，或有人動過)，**不要動**，回到第 3 步重新查詢。
   4. **核對通過才清理**：優先由提交人在新版「我的需求」按取消(後端會先取得取消權，之後即使另一個分頁還在傳，它的回填也會被拒，再清檔案、刪需求；清理失敗會保留文件、可重試)。提交人無法操作時，由主管按「重試清理並取消」(主管也可以取消)；若回報「清理未完成」(`cleanup-manual`)，照「清理入口與人工清理步驟」逐一處理，**不要**整個資料夾刪除。
   - **不要手動把 `pendingAttachments` 改成 0**：這會讓沒有附件的半成品看起來是已完成。
6. 回到第 3 步重新查詢，直到結果是 0 筆。

### 什麼情況要暫停回滾

- 新提交已暫停、或主管與代理人已暫停核准、駁回、改派這兩項，還有任何一項沒有確認。
- 查詢結果裡有任何一筆無法確認「這次上傳已停止」，或「完成進行中」「取消進行中」還沒走完。
- 清理前重新核對時，該筆已經不是「待審核、`pendingAttachments > 0`、附件為空」。
- 查詢結果不是 0 筆，而且還有未處理的(包含清理失敗等待重試的)。
- 有人正在核准、駁回或改派(確認暫停是為了避免審核到一半規則換版)。
- 有狀態異常的需求還沒由工程人員處理。

### 緊急情況：新規則造成大家無法使用，無法等所有上傳結束

可以先回滾，但**審核暫停不能省**：

1. 執行人與主管照上面第 1 步先暫停**核准、駁回、改派**(第 1 步第 3 點必須取得確認；提交也盡量照第 1 步第 2 點暫停)。
2. 照「回滾步驟」退回 Rules 與 Hosting。**五個新 callable、新版 `previewFile`、通知函式與兩個清理函式不要刪、不要退**。
3. **退回後立即**重新查詢 `pendingAttachments` 大於 0 的需求，把清單交給主管，標明「附件沒上傳完，不可核准或駁回」(舊分頁擋不住)。
4. 對清單裡每一筆照上面第 5 步處理。回滾期間新建的需求沒有這個欄位，不在清單裡，不需要處理。「取消中」的需求即使被舊分頁核准，取消也不會刪它(`state-changed`)，但它會是沒有附件的已發稿需求，要請提交人與主管確認。
5. **全部處理完，且再查一次是 0 筆**，執行人才宣布恢復，並由主管回覆確認後才恢復審核。若有無法確認而不能處理的，那幾筆要一直留在清單上，**主管不得核准或駁回它們**，直到提交人確認或文件被處理。

### 恢復條件

- **含 `final/` 附件的待審核需求無法用舊版編輯**(見「回滾影響」)：這是已知限制，不是恢復的阻擋，但恢復前必須做到：(1) 執行人列出受影響的需求(主控台 `requests` 篩選 `status = pending`，逐筆看 `attachments[].storagePath` 是否含 `/final/`)；(2) 通知這些需求的提交人與主管「暫時不能編輯，資料保留，等恢復相容版本後再改」；(3) 確認沒有人用主控台手動改過它們的附件。恢復相容版本(新版 Rules 與 Hosting)之後，這些需求就能再編輯，**不需要資料搬移**。
- 一般回滾：完成「回滾步驟」、最後一次查詢是 0 筆、**而且「驗收條件」的第 3~6 項再過一次(確認保留的 `previewFile`、`notifyOnAssign`、`notifyOnReassign` 仍是支援 `final/` 的新版：從 Firestore URL 下載得到、通知信沒有「連結無效」)**之後，執行人在群組宣布恢復，主管回覆確認。
- 緊急回滾：只有在上面第 5 步成立之後才恢復。
- 恢復後同仁若看到舊/新分頁的錯誤，照「舊分頁遇到時怎麼恢復」處理。

### 回滾驗收清單(先在隔離環境做一次，正式環境回滾後再做一次)

隔離環境 = 測試用的 Firebase 專案或本機 Emulator，**不碰正式資料**。步驟：把 Firestore Rules 與 Hosting 退到 `215681d`，Functions 保留新版(五個新 callable、`previewFile`、`notifyOnAssign`、`notifyOnReassign`、`cleanupOnDelete`、`cleanupOldAttachments`)，Storage Rules 不動。準備三筆待審核的測試需求：A 附件全是舊路徑；B 附件含 `final/` 複本(用新版完成流程建立)；C 沒有附件。

1. **A(舊路徑)**：舊版畫面可以編輯(對照組)。
2. **B(含 `final/`)**：舊版畫面編輯**預期被拒**(`permission-denied`)，連「只改說明」也是；這是已知限制，**記錄結果，不當成失敗**。被拒後 B 的文件完全不變(`attachments` 的 `url`、`token`、`generation`、`storagePath`、說明都沒動)。
3. **B 的附件**：用 Firestore 讀出的 `attachments[].url` 原封不動下載，有效 token 回 200、內容是預期版本；新版 `previewFile` 對 B 的 `final/` 附件預覽正常；發稿與改派通知(測試信箱)裡 B 的附件連結有效、沒有「連結無效」。
4. **其他寫入**：對 B 試核准、駁回、設計師推進狀態、結案，逐一記錄在舊 Rules 下的結果(上面「回滾影響」說明沒有逐一驗證過這些)；A、C 也各做一次當對照。
5. **待清理**：確認沒有 `retry: 'manual'` 的 `pendingFinalCleanup` 沒處理；`auto` 的沒有因回滾而被自動刪到被引用的複本(被引用的複本一律保留)。
6. **清理函式**：確認線上的 `cleanupOnDelete`、`cleanupOldAttachments` 是新版(不是基準版)；對測試需求重做「驗收條件」第 7 項 (b)(c)(e)(f)，保護的 `final/` 物件不被刪、結案清理只移除已處理附件的紀錄、保留仍保留物件的原紀錄與連結(不留失效連結)，無法解析路徑的附件原紀錄保留並可從 `attachmentPurgeReview` 查到。
7. **恢復**：把 Rules 與 Hosting 換回新版後，B 可以再編輯(改說明、新增與移除附件都成功)，原有附件的連結與 token 不變。

Rules 層(第 2 項)已有 Emulator 自動化測試(`test/rules/rollback-baseline-rules.test.js`)；**瀏覽器層(舊版畫面實際操作)與真實 Cloud Storage 沒有驗證過**，部署前要在隔離環境補做。

### 回滾步驟

1. Rules：Firebase 主控台 Firestore → 規則 → 版本記錄還原，或在 `215681d` 的內容上重新部署 `firestore:rules`。
2. Hosting：把已經部署過的站台都退回(`ts-mkd`；若方案 A 也部署了 `transcend-design` 就一併退回)。用主控台 Hosting 的版本記錄回復，或用 `215681d` 重新 build 後指定站台部署。
3. Functions：**五個新 callable 不要退、不要刪**(`215681d` 沒有它們，也無法用基準版重部署)，**`previewFile`、`notifyOnAssign`、`notifyOnReassign` 也都不要退**(基準版只認 `attachments/{id}/{檔名}`：預覽會拒絕 `final/` 路徑，通知信會把新流程的附件顯示成「連結無效」)。`cleanupOnDelete`、`cleanupOldAttachments` 也不要退(基準版用整個資料夾前綴刪除，會把受保護、等人工確認的 `final/` 複本一起刪掉)。五個新 callable 與五個既有函式都保留在新版。
4. 通知同仁重新整理(新分頁遇到舊規則會看到 permission-denied，狀況與上表「新分頁 + 舊規則」相同；首頁可能被瀏覽器快取最多 1 小時，見上)。
5. 再查一次 `pendingAttachments` 大於 0，確認是 0 筆，才進入「恢復條件」。

### 資料相容性

- 修正後建立的需求多一個 `pendingAttachments` 欄位。舊規則的各條更新規則只比對「有變動的欄位」，這個欄位沒變動就不影響舊規則；舊程式碼完全不讀它。
- 既有資料的格式沒有改變，舊資料不需要搬移；新流程完成的附件多了 `generation` 欄位，`storagePath` 指向 `attachments/{id}/final/{檔名}`。
- 舊版前端不認得 `final/` 路徑(不顯示連結、不會刪除它們)，資料與檔案都完整保留，新版畫面回來就看得到。**舊 Rules 也拒絕任何會寫入含 `final/` 附件清單的更新**，所以這些需求在回滾期間無法用舊版編輯(見「回滾影響」)。

## 待核准：Storage Rules 加強提案(只是提案，**沒有修改 `storage.rules`，不在任何部署清單裡**)

目前的修法不需要它。提案的用途：(1) 上面「相依前提」不成立時的替代方案(這時它就是**上線阻擋項**)；(2) 根治舊附件(`attachments/{id}/{檔名}` 那一層)仍可被提交人覆蓋或刪除的問題。**沒有你的核准不會動。**

### 要改的路徑與權限

只改 `match /attachments/{requestId}/{fileName}` 這一個區塊的 `update` 與 `delete`；`create`、`read`、最後的 catch-all 全部不動。

| 操作 | 現在 | 提案 | 影響的角色 |
|---|---|---|---|
| `create`(新增物件) | 白名單、< 10MB、檔名格式、內容類型、manager 或(待審核的提交人) | **不變**(新需求與編輯要新增原檔，仍要能用) | 無 |
| `update`(覆蓋既有物件) | 同上 | **只有 manager**(提交人不能再覆蓋任何物件) | 提交人：失去覆蓋。新流程的檔名都帶隨機碼，不會覆蓋；沒有功能受影響 |
| `delete` | manager 或(待審核的提交人) | **只有 manager**；所有清理交給後端(Admin SDK 不受規則限制) | 提交人：失去刪除(含自己失敗上傳的清理) |
| `read` | 目前正式環境與 Git 基準版**不同**(已知) | **完全不動，沿用正式環境現行的那一份** | 無 |

兩個站台共用同一份規則(同一個專案)，影響相同。

### 避免覆蓋現有正式設定(最重要)

正式環境的 Storage 規則與 Git 基準版不同(讀取規則被還原過)。**不能直接 `firebase deploy --only storage` 把 repo 的 `storage.rules` 推上去**。流程：
1. 在主控台 Storage → 規則，**複製目前已部署的完整規則文字**，存成檔案備份(這也是回滾用的來源)。
2. 把它跟 repo 的 `storage.rules` 做 diff，確認差異只有讀取那一段(以及你已知的)；不是的話先停下來。
3. 以「已部署的文字」為基礎，只改上表的 `update`、`delete` 兩個 allow，產生提案檔，**再給你看 diff**，核准後才部署。
4. 部署指令只有 `--only storage`，而且要用提案檔(不是 repo 現有檔)。

### 舊附件與舊分頁相容

- 舊附件的讀取、預覽、下載：不變(讀取規則不動，下載連結帶憑證不經規則)。
- 舊分頁(基準版)：新增上傳仍可用；它「編輯時刪除被移除的舊附件」與「失敗回滾時刪除自己上傳的檔案」會被擋(只是留下孤兒檔案，不影響資料；需求文件被刪時 `cleanupOnDelete` 還會清第一層)。
- 新版分頁：編輯失敗時客戶端清自己上傳的原檔會被擋。**要先配合一個小改動**：讓 `editRequest` 失敗時由後端清理該次宣告的原檔(後端本來就知道路徑)；在那個改動完成並測過之前，不要部署這份規則。

### 測試與回滾

- 測試(`test/rules/storage.rules.test.js` 擴充)：提交人對待審核需求的物件覆蓋、刪除被擋；新增仍可；manager 覆蓋、刪除可；其他角色、未登入、停用帳號行為不變；讀取行為與「已部署版本」一致(以提案檔為準跑，不是用 repo 版本)；`final/` 與其他路徑仍被全擋。
- 回滾：重新部署第 1 步備份的「已部署規則文字」(或主控台版本記錄還原)。這個回滾只還原權限，不影響任何資料。

### 與其他部署的相依順序

Functions(含 `editRequest` 的後端清理改動) → Hosting(兩站) → Firestore Rules → **最後**才部署 Storage Rules。先部署 Storage Rules 會讓舊分頁與新版編輯頁的清理立刻失敗。

## 附件上限

- 產品上限維持 10 個(`MAX_ATTACHMENT_COUNT = 10`)。新建 → 上傳 → 後端完成：0、1、10 個附件都可完成；11 個在建立時就被規則擋(`pendingAttachments` 最多 10)，後端也拒絕超過 10 個的清單；編輯時新增到第 11 個被後端拒絕(`too-many`)。
- 既有 7~10 個附件的待審核需求仍可編輯其他欄位，附件的移除、替換、新增走 `editRequest`(Emulator 實測)。附件的規則驗證已移到後端，Firestore 規則不再逐筆驗證附件，所以不再有 1000 運算式預算的問題。與 `215681d` 的對照見 `docs/firestore-rules-expression-limit.md` 最後一節；
  `215681d` 的規則在 Emulator 上新建需求回填超過 2 筆附件就超過 1000 運算式的上限。這個結果**只在 Emulator 看到，還沒有在正式 Firestore 驗證**。

## 附件沒存完的需求(pendingAttachments)與附件寫入的狀態與處理

所有「寫入附件清單」都由可信後端在 Firestore 交易裡處理(新需求只能以空清單建立；完成、取消、編輯都走 callable)，共用同一套狀態判斷(`attachmentLockState`)；Firestore 規則只放行「確實沒有旗標的舊資料或值為 0」，而且客戶端不能寫 `attachments`。

| 狀態 | 誰能做什麼 |
|---|---|
| 建立後上傳中 | 主管、代理人不能核准/駁回(畫面灰掉；callable 與規則也擋)。提交人在「我的需求」看到「附件上傳中」，不能編輯。客戶端不能自己解鎖，只有後端驗證通過才會歸零。 |
| 後端完成 | 驗證筆數等於建立時宣告的數量、路徑都屬於這筆需求且不重複、Storage 物件都存在且資料夾內沒有多餘檔案、大小合理。通過後把物件**複製到這次操作獨占的 `final/{opId}-{序號}-{檔名}`**(指定來源 generation，確認雜湊一致)，設定一次下載 token 並確認與複本一致，在交易裡寫入複本的引用(含 `sourcePath`、`generation`)並解鎖；大小與下載連結由後端取得，不採用客戶端的值。之後才刪客戶端的原檔。重試安全：回報已完成，不重設 token、不換複本。 |
| 驗證後、解鎖前提交端刪除或覆蓋來源 | 複製失敗或雜湊不符 → 完成被拒、需求維持鎖定、沒有複本被引用；複製之後才動來源 → 不影響，需求引用的是驗證過的複本(內容、下載都正確)。 |
| 兩個完成呼叫交錯(同一次提交重複送出) | 各自寫到自己獨占的複本路徑，先提交的發布、後到的發現已完成：只清自己獨占的複本、回報已完成，先到的複本與 token 完全不變；後到的在清理前先讀 Firestore，先到的複本被引用，所以不會被誤刪。 |
| 寫入成功但回應遺失(完成或編輯) | 複本已被文件引用，失敗收尾看到引用就保留，不會當成失敗品刪掉；重試回報已完成(完成)或因清單已變而被擋(編輯)，連結與 token 不變。 |
| 提交結果無法確認 | 有 generation 的複本保留並記為 `pendingFinalCleanup`(`auto`)，需求維持鎖定；下一次成功的完成/編輯清掉沒被引用的複本(帶 generation)。 |
| 複製被拒(412)、複製結果不明、複製後沒有 generation | 不刪、不 stat 目的路徑，記為 `pendingFinalCleanup`(`manual`)，需人工確認；自動清理不會再碰它。文件若已引用該複本，物件與 token 一律保留。 |
| 上傳失敗 | 頁面呼叫後端取消：先在交易裡取得取消權(之後的回填一律被拒)，再清這次上傳的第一層原檔與有可信 generation 的複本，最後刪需求。有 `final/` 複本無法證明是這次建立的(manual 記錄、沒有記錄、版本對不上)時，需求保留、畫面顯示「清理未完成」，**不回報已取消，也不會另建一筆**。 |
| 完成成功但回應遺失 | 頁面先試取消：未核准時回 `already-completed`，已核准時回 `not-pending`；兩種情況都改呼叫 `confirmRequestSubmission` 確認**同一次提交**：必須是提交人本人、附件鎖已解除且有後端完成紀錄、文件引用的附件的 `sourcePath`(客戶端這次上傳的位置，含需求 id 與隨機檔名)剛好等於這次上傳的那一組(複本路徑每次操作都不同，不用來比對)。確認成功才視為送出成功(不重複建立、不刪已完成的附件，連結與 token 不變)。 |
| 不會被當成成功的情況 | `not-found`、`permission-denied`、逾時、清理中斷、確認被拒(`mismatch`、`not-completed`、`not-verified`、其他帳號)都**不是**成功：回報「無法確認是否已送出，請到我的需求查看」，或保留為待重試的未完成需求，不重複建立。 |
| 取消先成功 / 完成先成功 | 取消先：之後的完成被拒，檔案與需求都清掉。完成先：之後的取消被拒，不刪任何檔案。 |
| 清理中斷/部分失敗 | 需求保留為「取消中」，記錄失敗的路徑與次數，不能審核；提交人按「重試清理並取消」從中斷處繼續；只清屬於這筆需求資料夾的物件，不動別筆需求、被引用的附件或其他資料夾。 |
| 上傳到一半關閉分頁/斷線 | 需求維持鎖定。超過 10 分鐘後「我的需求」顯示「附件未完成」並出現取消按鈕。**10 分鐘只是畫面提醒與按鈕出現的資格，不是上傳已停止的證據**：就算另一個分頁還在上傳，取消取得取消權後它的回填也會被拒。取消生效後才寫進 `attachments/{id}/` 第一層的檔案(舊分頁還在傳)可能殘留；需求被刪除時 `cleanupOnDelete` 還會再清一次第一層(`final/` 只刪有可信 generation 的)。 |
| 編輯附件(新增、移除、替換) | 客戶端把新檔案上傳到 `attachments/{id}/`，呼叫 `editRequest`：後端驗證並複製新檔案，欄位與附件在同一個交易裡寫入。載入後別人先改了附件 → 整個放棄(`attachments-changed`)，不覆蓋對方，自己這次寫出的複本被清掉；任何失敗都保留原附件與原欄位，**舊附件完全不動**。成功後：被移除的 `final/` 舊附件依「交易裡讀到的舊紀錄」帶 generation 刪除(版本不符或沒有可信 generation 就保留並記 `manual`)；第一層的舊格式附件與客戶端原檔照路徑刪(盡力而為)。拿不到新複本的可信 generation 時，這次編輯在寫入前失敗(只移除附件、只改文字不受影響)。 |
| 兩個分頁同時送出 | 各自一筆需求、各自的檔案路徑，互不影響；一個失敗只清自己的檔案。 |
| 異常旗標(null、字串、負數、小數、超過 10 …) | 核准、駁回、完成、取消、編輯一律不放行；只有確實沒有該欄位的舊資料視為相容。 |

## 並行編輯(審核頁)

- 儲存時的比對基準(`base`)是使用者**開始改那個欄位時**看到的原始值，在草稿裡固定，之後即時更新(onSnapshot)不會改掉它；只送使用者真的改了的欄位(改回原始值視為沒改)。初次核准時手動改交期套用同一原則。
- 同一欄位被別人先存：伺服端回報衝突，畫面丟掉該欄位的草稿改顯示最新值，別人的值保留；不同欄位的修改各自保留。
- 核准與事後編輯的授權(帳號、主管/代理人、代理有效期間)與寫入需求在**同一個 Firestore 交易**裡讀取與判斷，每次交易嘗試都用伺服器時間重新判斷。

## 還沒在真實瀏覽器驗證的場景(需要登入帳號)

審核頁與提交頁需要登入，這邊沒有帳號。**已測到的層級**：純函式與前端實際產生的 payload(單元測試)、後端核心函式(Emulator，Firestore + Storage，事件順序由 hooks 控制)、真實 Firestore Rules 與 Storage 規則下的完整流程與競態(Emulator 整合測試)。**缺少的**：React 畫面本身(沒有元件測試工具，也沒有用兩個瀏覽器分頁實際操作)。部署前請在 Preview 或測試帳號走一遍：

1. planner 新建需求並附 1 / 7 / 10 個附件，成功後「我的需求」顯示正常，主管審核頁可核准，附件可預覽與下載(`final/` 複本)。
2. 上傳途中關閉分頁 → 10 分鐘內主管審核頁顯示「附件還在儲存中」且按鈕不可按；超過 10 分鐘後提交人看得到「附件未完成」，按取消後檔案與需求都清掉；故意讓清理失敗時看到「取消中」與「重試清理並取消」。
3. **完成的回應遺失**：新建需求時讓完成呼叫逾時(例如瀏覽器開發工具離線)，主管核准後，提交人重試，確認畫面恢復成功、沒有重複需求。
4. **兩個瀏覽器分頁的並行編輯**：A 開始改交期，B 存了同一欄位，A 收到即時更新後才按儲存 → A 看到衝突提示且 B 的值保留；改不同欄位 → 各自保留；初次核准時手動改交期，提交人之後又改了交期 → 核准被擋要求重新確認。
5. **兩個瀏覽器分頁的取消競態**：分頁 A 上傳中，分頁 B(我的需求)按取消 → A 的完成被拒、需求與檔案清乾淨；A 先完成 → B 的取消被拒、檔案保留。
6. **兩個分頁同時編輯附件**：兩個編輯頁載入同一筆需求，各自新增不同檔案後存檔 → 只有一個成功，另一個提示「被另一個視窗改過」。
7. 編輯有 7~10 個附件的待審核需求：移除、替換、再新增(走 `editRequest`)，失敗時原附件保留。
8. 審核頁核准：缺設計師、交期格式錯誤、設計師被停用的錯誤訊息文字與重新整理流程。
9. 代理人視窗在生效/到期時間點(台北時間 00:00)自動切換按鈕，不重新整理也會更新。
10. 舊分頁(部署前就開著、沒重新整理)新建/核准/改附件時看到的錯誤訊息，確認使用者看得懂要重新整理(目前只會顯示 permission-denied)；以及用 215681d build 的舊版頁面連 Emulator 的瀏覽器層驗證(見「舊分頁的寫入阻擋」)。
11. 寄信一律用 mock 測過；真實寄信(收件人驗證、CC、公司通知信箱、附件連結)需要在測試用的 Firebase 專案或測試帳號驗證，不要在正式資料上試。
12. `hosting:ts-mkd` 的篩選結果：Codex 已離線確認只有 `ts-mkd`；實際部署時再看一次輸出。`hosting:transcend-design` 與 `functions:` 範圍的寫法尚未驗證。
13. 回滾流程(暫停通知與主管確認、主控台篩選、各種附件鎖與物件版本狀態的判讀與處理、確認上傳已停止、卡住需求的清理)沒有在真實資料上走過。
14. `transcend-design` 的實際使用人數、Firebase Auth 授權網域是否含它：沒有權限查，未驗證(見「上線阻擋項」)。
15. 首頁 `/` 的 1 小時快取(`max-age=3600`)在部署後實際造成多少人拿到舊版：需要在真實部署後用一個沒開過的瀏覽器分頁觀察。
16. **真實 Cloud Storage**：複本複製(指定來源 generation)、雜湊比對、下載憑證、清理，只對 Storage Emulator 測過；Emulator 與正式環境可能有差異，部署前請在測試用的 Firebase 專案實際跑一次完整流程。已知的 Emulator 差異：
    - Emulator **不會執行**「複製目的物件必須不存在」與「刪除指定 generation」這兩個前置條件(實測：複製到已存在的路徑照樣覆蓋、刪錯版本照樣刪掉)。所以：路徑獨占由測試直接驗證；前置條件用「假的 bucket」驗證請求內容(轉接器確實送出)、用「會執行前置條件的轉接包裝」驗證程式在版本對不上時保留並記錄待清理；**已在隔離測試專案 `team-scheduler-test` 的真實 Cloud Storage 驗證(不是正式環境)**：目的路徑已有物件時複製回 412、不覆蓋；刪除帶錯誤 generation 回 412 且物件保留，正確 generation 可刪；指定已不存在的來源 generation 回 404，沒有改用最新版(見「隔離雲端測試專案的驗收前提與目前狀態」；那是對轉接器的 API 驗證，不是完整的附件流程)。
    - 同樣，Emulator 不會回 412，也不會檢查複製時指定的來源 generation(實測：來源版本不符照樣複製成功)。失敗清理的分支(複製回 412、結果不明、回應沒有 generation、版本對不上、文件已引用)因此用「會模擬這些結果的轉接包裝」驗證：它在複製時把物件放到目的路徑再回 412、丟網路錯誤、或不回 generation，並記錄每一次 remove/stat 呼叫，斷言**沒有送出刪除請求、沒有 stat 目的路徑、記錄的 `retry`/`reason` 正確**。**這驗證的是清理程式的分支，不是 GCS 的行為。**
    - 取消與「從前端 `submitNewRequest` 開始的自動取消」、`cleanupOnDelete`(測試直接呼叫觸發器的 handler `handleCleanupOnDelete`，另有一項用 `cleanupOnDelete.run` 走真正的觸發器包裝，確認它呼叫同一個核心)、`cleanupOldAttachments`(`runCleanupOldAttachments`)都對 Firestore/Storage Emulator 跑實際流程；第 2 個複本的複製故障(412、結果不明、沒有 generation)用「可控制結果的 Storage 轉接」注入，generation 前置條件用 `strictStorage` 模擬。**這些故障注入與前置條件的執行都是模擬，不是真實 Cloud Storage。**
    - 測試啟動檢查(`FIREBASE_CONFIG` 兩種格式)：17 個拒絕案例用獨立子程序實際跑 `node --import ./test/setup-env.mjs`，退出碼都是 1、原因對應、未載入 SDK／Functions、Storage 請求數都是 0；對照組(合法 demo 設定檔、內嵌 JSON、`{}`)通過。設定檔內容是假的，沒有真實憑證，也沒有連任何雲端服務。
    - 需求刪除觸發器(實際 `cleanupOnDelete` 入口與其 handler)：刪除前快照裡同一個 `final/` 路徑有待人工確認附件與 generation 相符的 `auto` 記錄，兩種衝突形態用同一事件各執行兩次，對受保護路徑的刪除請求數是 **0、0**，物件內容與版本不變，沒有重建需求文件，無衝突的正常附件首次帶原 generation 清掉；另用 `cleanupOnDelete.run` 走真正的觸發器包裝；日誌斷言只含需求 ID、路徑與原因。請求計數用測試轉接包裝，**generation 前置條件仍是模擬**。
    - 環境隔離：`bucketConfig.test.js`(純函式，假 bucket 計數，**不連任何 Storage**)驗證：核准對應、設定缺失/不在核准表/來源矛盾/隔離專案誤配正式 bucket/Emulator 配正式專案/轉接器開啟的 bucket 與核准不符，六種轉接器操作(列表、stat、複製、下載 URL、兩種刪除)全部在碰到 Storage 之前丟 `StorageConfigError`，**Storage 呼叫數 = 0**；整合測試用名稱與正式不同的本機測試 bucket，驗證同一設定用於轉接器、URL 產生、驗證與實際下載(對 Emulator 發 HTTP)，正式 bucket 的 URL 被拒。真實雲端專案的專案 ID/bucket 對應沒有驗證。
    - 人工確認與 `auto` 衝突(實際 `runCleanupOldAttachments`)：兩種衝突形態各跑三輪，對受保護路徑的刪除請求數都是 0 (0, 0, 0)；另測 sweep 遵守同一保護。
    - 嚴格驗證案例(實際 `runCleanupOldAttachments`)：URL 與 `storagePath` 指向不同的兩個物件、舊附件只有 URL 且指向其他 bucket(本地 bucket 放同路徑物件；測試只對本地 Emulator 發請求)、未通過驗證的 `final/` 紀錄(其 generation 不能當刪除依據)，三者首次與重跑三輪都**沒有對受保護物件送出任何刪除請求**，原紀錄與 URL 不變、人工確認一筆、沒有 `attachmentsPurgedAt`，同筆合法 `final/` 附件首次帶原 generation 清掉；另有「沒有 `storagePath` 但 URL 通過驗證的合法舊附件仍可清理」的對照。
    - 無法解析路徑的案例：舊附件檔名超過 200 字，物件確實存在於 Storage Emulator、列得出來、有有效下載 token。首次對該物件的刪除注入 503(轉接包裝，模擬)，但**斷言修正後根本不會提出該刪除請求**(故障從未被觸發、任何一輪的刪除請求都不含它)；解除故障後重跑三次，舊檔仍在、Firestore 原 URL 對 Emulator 實際 HTTP 下載回 200 且內容不變、原紀錄不變、`attachmentPurgeReview` 始終一筆、沒有 `attachmentsPurgedAt`；同筆正常 `final/` 附件首次被帶原 generation 刪除並只移除自己的紀錄。
    - 結案清理的部分成功案例(A 刪除成功、B 回 503)：B 的 503 是用轉接包裝注入，A 的刪除是對 Emulator 真的執行；斷言 A 的物件與紀錄移除、B 的紀錄與 Firestore 原 URL(實際 HTTP 下載回 200、內容正確)保留、未設定 `attachmentsPurgedAt`、解除故障後重跑只處理 B、再重跑不送刪除、每個 `final/` 刪除都帶原記錄的 generation。**generation 前置條件的執行仍是模擬(`strictStorage`)。**
    - 凡是斷言「既有複本沒被動到」的地方，都用 Firestore 存的 `attachments[].url` 對 Storage Emulator 實際發 HTTP 下載(有效 token 回 200、內容是預期版本、token 與 generation 不變)。這是 Emulator 的行為，**不是真實 Cloud Storage**。
    - 複製回應裡的 `generation`(`resp.resource.generation`)在 Emulator 有回；真實 Cloud Storage 的複製(rewrite)回應**已在隔離測試專案 `team-scheduler-test` 驗證同樣帶 `resource.generation`**，與物件實際版本、Firestore 保存的版本一致(正式環境尚未驗證)。**若正式環境的回應沒帶，程式會視為「沒有 generation」：凡是需要建立新複本的提交或編輯，都會在 Firestore 寫入新附件前失敗**(完成或編輯被拒，不是只多出孤兒物件)；複製出來的物件保留並記為 `manual`，不會被自動刪除。無附件提交、只改文字、只移除附件不受影響。這是正式部署前在隔離測試專案用真實 Cloud Storage 驗證的停點，Emulator 結果不能取代。
    - Emulator 對自訂中繼資料(下載 token)是「附加」(複製來的來源 token 仍有效)，真實 Cloud Storage 依其文件行為是「取代」(隔離測試專案的實測只確認 URL 的 token 有效、下載回 200，沒有另外驗證取代語意)；所以測試驗證的是「URL 的 token 是物件上有效的 token，而且是最近設定的那一個」，而不是「物件上只有一個 token」。
    - 下載測試是對 Storage Emulator 發 HTTP 請求(網址取自 Firestore 存下的 `attachments[].url`，只把 `https://firebasestorage.googleapis.com` 換成 Emulator 位址)，Emulator 會檢查 token(有效 200、錯誤或沒有 403)；這是 Emulator 層級的驗證，**不是真實 Cloud Storage**。
    - 真實雲端(隔離測試專案 `team-scheduler-test`，2026-12-03)：結案清理核心對「URL 與 `storagePath` 不一致」這一種衝突形態實測，首次與兩種重跑對受保護路徑的刪除嘗試與實際請求都是 0，原 URL 不帶授權標頭下載 HTTP 200，正常附件首次帶原 generation 清掉(1 次嘗試、1 次請求)。**只有這一種形態在真實雲端跑過**；上面其他形態、取消、編輯移除、需求刪除觸發器仍只有 Emulator 與模擬轉接包裝的結果，實際排程觸發也沒驗證。
17. **正式環境已部署的 `storage.rules` 是否符合相依前提**(最後的 catch-all 全擋、`attachments` 底下只有單層 match)：沒有權限查，未驗證。**這是上線阻擋項**，見「附件的版本與寫入權限」。
