# 發稿流程修正：部署切換、回滾與舊版頁面行為

分支 `fix/request-flow-validation`(基準 `215681d`；上一輪審查基準 `d8cdfa9`，本修訂是它之上的新 commit，SHA 見交付說明)。這份只是審查與日後部署用的說明，**這個分支尚未部署**。
本修訂新增附件完成/取消的可信後端(兩個 callable)、審核頁並行編輯基準、交易內授權；部署清單、失敗停點與回滾相容性都已更新。

## 上線阻擋項：transcend-design 站台(未解決前不能部署 Rules)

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

### 三個部署單位與彼此的依賴

| 單位 | 內容 | 部署範圍 |
|---|---|---|
| Functions | 三個新 callable：`reviewRequest`(核准、事後編輯的伺服器端驗證)、`completeRequestAttachments`(後端驗證附件後解鎖)、`cancelRequestUpload`(取得取消權、清理、刪未完成的需求)；`notifyOnAssign` / `notifyOnReassign` 寄信前重新驗證收件人 | `functions:reviewRequest,functions:completeRequestAttachments,functions:cancelRequestUpload,functions:notifyOnAssign,functions:notifyOnReassign` |
| Hosting(兩個站台) | 審核頁改呼叫 callable，編輯保存「開始改的那一刻的原始值」；送出需求改成「先建立、上傳、呼叫後端完成」；編輯用交易；我的需求可取消中斷的需求(後端處理) | `hosting:ts-mkd` 與 `hosting:transcend-design`，分兩次部署同一個 `dist` |
| Firestore Rules | 封掉客戶端直接核准/事後編輯；建立需求要帶 `pendingAttachments`；客戶端不能改或解除這個旗標，鎖住的需求不能由提交人改或刪；附件驗證改寫(10 筆可通過) | `firestore:rules` |

不在範圍內：`storage`(Storage Rules)、`firestore:indexes`、上面列出以外的其他 Functions。這個分支不改 `storage.rules`；基準 `215681d` 的 `storage.rules` 是「他部門申請人只能讀自己需求的附件」那一版，正式環境目前跑的是另一個還原版(只存在於主要資料夾尚未提交的修改)，加入 storage 範圍會把它蓋回去。

### 函式清單、部署範圍與回滾相容性

這個分支新增三個 callable(`reviewRequest`、`completeRequestAttachments`、`cancelRequestUpload`)並修改兩個既有觸發器。**基準 `215681d` 沒有那三個 callable**，所以不能「用基準版重新部署」把它們退回去；要讓它們消失只能 `firebase functions:delete`(正式環境操作，需要另外核准)，通常不需要，也不建議(見下表)。

| 函式 | 基準 `215681d` | 這個分支 | 部署範圍 | 回滾時 |
|---|---|---|---|---|
| `reviewRequest`(callable) | **沒有** | 新增：核准、事後編輯的伺服器端驗證 | `functions:reviewRequest` | **保留**。沒人呼叫就沒作用；新版分頁仍開著時還會用到。不能用基準版重部署 |
| `completeRequestAttachments`(callable) | **沒有** | 新增：驗證筆數、路徑、Storage 物件後寫入附件並解鎖 | `functions:completeRequestAttachments` | **保留**。回滾後仍開著的新版分頁要靠它完成上傳；不能用基準版重部署 |
| `cancelRequestUpload`(callable) | **沒有** | 新增：取得取消權、清檔案、刪未完成的需求 | `functions:cancelRequestUpload` | **保留**。用來處理回滾前後留下的未完成需求；不能用基準版重部署 |
| `notifyOnAssign`、`notifyOnReassign`(觸發器) | 有 | 寄信前重新驗證收件人 | `functions:notifyOnAssign,functions:notifyOnReassign` | **可以退回**：在基準版(`ts-wt-baseline`)資料夾用同樣的 `--only` 範圍重新部署這兩個，不會影響上面三個(只指定範圍的部署不會刪除其他函式)。也可以保留，新驗證與舊規則並存沒有問題 |
| 其他所有函式(`cleanupOnDelete` 等) | 有 | 沒改 | 不在範圍內 | 不動 |

**絕不要用不帶範圍的 `firebase deploy` 或 `--only functions`**：從基準版資料夾這樣部署，Firebase 會詢問是否刪除「原始碼裡沒有的函式」，答 yes 會把三個新 callable 刪掉。

**三個 callable 要一起部署、一起保留**：新版 Hosting 的新建需求需要 `completeRequestAttachments` 與 `cancelRequestUpload`，審核頁需要 `reviewRequest`。缺任何一個：
- 缺 `completeRequestAttachments`：新建需求的上傳完成後回填失敗；頁面會呼叫 `cancelRequestUpload` 取消。
- 缺 `cancelRequestUpload`：失敗後無法取消，需求留在「附件未完成」，要靠主控台處理(見回滾章節)。
- 缺 `reviewRequest`：核准與事後編輯回 `functions/not-found`。

### 舊分頁與新版函式

- **基準版(部署前就開著的舊分頁)**：不會呼叫這三個 callable，不受影響；它的新建與核准會被新 Rules 擋下(見「中間狀態」)。
- **新版分頁在 Hosting 被回滾之後仍開著**：它們繼續呼叫這三個 callable，只要函式還在就照常運作，所以回滾時不要刪除這三個函式。新建需求在舊 Rules 下會被擋(新分頁多送 `pendingAttachments`)，但回滾**之前**已經建立、還在上傳的需求，仍能透過 `completeRequestAttachments` 完成(Admin SDK 不受 Rules 影響)。
- **函式更新之後才重新整理的分頁**：callable 的名稱與參數(`requestId`、`attachments: [{name, storagePath}]`)保持相容，之後只能做向下相容的修改；若將來要改參數，要先讓兩個版本並存。

### 部署期間的暫停範圍與恢復條件(適用整個方案 A)

**從部署 Functions 之前就暫停，到全部驗證完才恢復**，中間不分段放行：

- **暫停範圍**：新提交需求、核准、駁回、改派(事後編輯指派、交期、備註)。四項都暫停，因為 Functions、兩個 Hosting、Rules 是分幾個步驟生效的，每個中間狀態都有一種操作會失敗或寫到不一致的資料(見下面「中間狀態」)。
- **誰確認**：執行人公告並記下暫停時間；主管明確回覆「我與代理人已暫停核准、駁回、改派」。代理人是否有效，看主控台 `settings/reviewDelegation` 的 `loginEmail`、`startsAt`、`expiresAt`，有有效代理人要取得本人確認。沒有主管回覆，不開始部署(步驟 1)。
- **暫停只能靠人工**：系統沒有開關，所以公告後執行人仍要確認 T0 之後沒有新建的需求(主控台 `requests` 依 `createdAt` 排序)。
- **何時才能恢復**：以下**全部成立**，執行人才宣布恢復，主管回覆確認後才恢復核准、駁回、改派，之後才恢復新提交：
  1. `ts-mkd` 與 `transcend-design` 都載入新版 bundle(通過下面「核對兩站都載入新版 bundle」，兩站都要)。
  2. 共用的 Firestore Rules 已生效(步驟 4 的部署輸出成功)。
  3. **驗證舊分頁的寫入會被擋下**：事先(部署前)用測試帳號(planner、主管各一)在瀏覽器開舊版分頁並保持開著，並備好一筆測試用的待審核需求(只供核准被擋的測試，被擋就不會改動它)；Rules 生效後，在**這個舊分頁**嘗試新建需求與核准，兩者都應該出現 permission-denied，且**沒有建立或改動任何需求**(被擋的寫入不會留下資料，事後在主控台確認沒有新文件、測試需求的狀態沒變)。若舊分頁的寫入沒有被擋，代表 Rules 沒有生效或範圍不對，**不要恢復**，進入「回滾」。
  4. 新版分頁走一遍待驗證清單的 1~5 項。
- 任何一項不成立：維持暫停，修正或進入「回滾」；不得先放行其中一種操作。

### 切換順序與各步驟失敗時停在哪裡

為什麼 Rules 放最後：新 Rules 一生效，所有還在跑舊程式的分頁(包含瀏覽器快取的舊首頁、開著的舊分頁)的新建、核准都會被擋。先換 Hosting、最後才封 Rules，可以讓舊分頁盡量晚一點受影響；代價是 Hosting 先生效到 Rules 生效之間，新版頁面新建需求會被擋(新版多送 `pendingAttachments`，舊 Rules 不收)，所以**在部署 Functions 之前就要暫停新提交、核准、駁回、改派**，這段空窗縮到幾分鐘，也避免任何人在中間狀態下操作。

| 步驟 | 指令(都要帶 `--project team-scheduler-dc7ce`) | 失敗時 |
|---|---|---|
| 0. 準備 | 通過 lint、`npm test`、`npm run test:rules`、Functions 測試；`npm run build` **只跑一次**，記下 `dist/index.html` 與 `dist/assets/*.js` 的 SHA-256；公告維護窗口，並依上面「部署期間的暫停範圍與恢復條件」暫停新提交、核准、駁回、改派(主管回覆確認)，事先開好舊版測試分頁；確認部署範圍不含 storage | 任何一項失敗：**停在這裡**，什麼都還沒部署 |
| 1. Functions(五個函式一起) | `npx firebase deploy --only functions:reviewRequest,functions:completeRequestAttachments,functions:cancelRequestUpload,functions:notifyOnAssign,functions:notifyOnReassign --project team-scheduler-dc7ce`；部署後用 `npx firebase functions:list --project team-scheduler-dc7ce`(唯讀)確認五個都在 | **停在這裡**，什麼都不要往下做。新 callable 沒人呼叫，`notifyOn*` 只讓錯誤收件人不寄信，使用者看不到差異；**只部署成功一部分也一樣停**：缺任何一個 callable，新版 Hosting 就會壞(見上方「函式清單」)，所以五個都確認存在才能進步驟 2。修好重試或放棄，不需要回滾其他東西 |
| 2. Hosting `ts-mkd` | `npx firebase deploy --only hosting:ts-mkd --project team-scheduler-dc7ce`，之後做下面「核對新版 bundle」 | **停在這裡**，不要部署 Rules、不要動 `transcend-design`。兩站仍是舊版，行為不變；重試即可 |
| 3. Hosting `transcend-design` | `npx firebase deploy --only hosting:transcend-design --project team-scheduler-dc7ce`(同一個 `dist`，不重新 build)，之後同樣核對 | **停在這裡，不要部署 Rules**。此時 `ts-mkd` 是新版、舊 Rules 下新建需求會被擋：優先重試這一步；來不及就把 `ts-mkd` 的 Hosting 回復到上一版，讓兩站回到一致。**任何一站還在舊版時都不能部署 Rules** |
| 4. Firestore Rules | `npx firebase deploy --only firestore:rules --project team-scheduler-dc7ce` | 部署被拒(語法錯誤)時 Rules 維持舊版：兩站是新版、Rules 是舊版，新建需求被擋。立刻修正重試；超過幾分鐘修不好，就依「回滾」把兩站 Hosting 回復到上一版 |
| 5. 驗證 | 兩站首頁與 bundle(下面「核對新版 bundle」)；**舊版測試分頁的新建與核准被擋下**(Rules 生效後才做；這個行為事先已在隔離環境驗證，見下一節)；用測試帳號走一遍「待驗證清單」的 1~6 項 | 驗證失敗：進入「回滾」，先走暫停與檢查 |
| 6. 恢復 | 「部署期間的暫停範圍與恢復條件」四項**全部成立**後，先恢復核准、駁回、改派，再恢復新提交，並通知同仁**強制重新整理(Ctrl+F5)** | — |

`hosting:ts-mkd` 的範圍：Codex 已用 Firebase CLI 15.24.0 與基準版 `firebase.json` 離線確認，篩選結果只有 `ts-mkd`；`hosting:transcend-design` 的寫法同理但尚未驗證。**每一次部署都先看輸出**，確認只列出預期的站台或函式、沒有 storage，不符就中止。

兩站沒有核准前，**不要部署 Rules**。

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

Rules 與 Hosting 要成對退回，只退一邊會落入上表的不相容組合；**兩個站台(`ts-mkd`、`transcend-design`，凡是部署過的都算)都要退**。三個新 callable 要**保留**(見上方「函式清單」)：沒人呼叫就沒作用，退回後仍開著的新版分頁還要靠它們完成或取消上傳。`notifyOn*` 可以退回基準版，也可以保留。

### 為什麼回滾前要先處理「未完成附件」的需求

新流程建立的需求在附件存好之前 `pendingAttachments > 0`，這個鎖由**新 Rules 與新 callable** 執行。舊 Rules 與舊分頁完全不認得這個欄位：

- 退回後，鎖住的需求(`pendingAttachments > 0`、`attachments` 是空的)**會立刻變成可以被舊分頁核准或駁回**，半成品(沒有附件)就會進入可審核狀態，包括「取消中」(已有 `cancelRequestedAt`)的需求。
- 取消流程在最後刪除文件之前會再確認狀態仍是「待審核且取消中」；如果退回期間這筆被舊分頁核准了，取消**不會刪除**它，回報 `state-changed`，文件保留給人工處理。
- 在新版分頁上傳中的需求，回滾**不會**讓完成回填失敗(完成走 callable，不受 Rules 影響)；它會在上傳完成後照常解鎖。所以「完成進行中」的需求不需要處理，等它完成即可。

### 附件鎖的狀態與判讀(主控台的 `requests` 文件欄位)

| 狀態 | 欄位特徵 | 意義 | 回滾前怎麼處理 |
|---|---|---|---|
| 沒有鎖 | 沒有 `pendingAttachments`，或值是 `0` | 舊資料，或附件已由後端驗證並寫入 | 不用處理 |
| 上傳中 | `pendingAttachments` 是 1~10 的整數，沒有 `cancelRequestedAt` | 提交人正在上傳，或已中斷 | 等它完成(欄位變 0)；或確認中斷後走取消流程。**不要**把 `pendingAttachments` 改成 0 |
| 完成進行中 | 同「上傳中」，但 `attachments` 仍空、Storage 資料夾 `attachments/{id}/` 內檔案數等於 `pendingAttachments` | 後端可能正在驗證/寫入(callable 逾時上限 120 秒) | 暫停後等 3 分鐘再查；變成 0 就是完成了。仍沒變而且提交人確認頁面已關閉，才當成「上傳中」處理 |
| 取消進行中 | 有 `cancelRequestedAt`，近 3 分鐘內 | 後端正在清理，結束後文件會消失 | 等 3 分鐘，文件消失就完成了 |
| 清理失敗(取消中) | 有 `cancelRequestedAt`，超過 3 分鐘仍在；通常有 `cleanupAttempts`、`cleanupFailedPaths` | 檔案沒清乾淨，系統保留文件等重試 | 請提交人在新版「我的需求」按「重試清理並取消」；或主管在主控台先刪 `attachments/{id}/` 底下的檔案、再刪這份文件。**不要**改旗標 |
| 狀態異常 | `pendingAttachments` 是 `null`、字串、布林、負數、小數或超過 10 | 資料被改壞 | 審核、完成、取消全都不放行；由工程人員處理，不要手動改成 0 |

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
   4. **核對通過才清理**：優先由提交人在新版「我的需求」按取消(後端會先取得取消權，之後即使另一個分頁還在傳，它的回填也會被拒，再清檔案、刪需求；清理失敗會保留文件、可重試)。提交人無法操作時，由主管在主控台先刪 `attachments/{文件 id}/` 底下的檔案、再刪該文件；之後請提交人重新送出。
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
2. 照「回滾步驟」退回 Rules 與 Hosting。**三個新 callable 不要刪**。
3. **退回後立即**重新查詢 `pendingAttachments` 大於 0 的需求，把清單交給主管，標明「附件沒上傳完，不可核准或駁回」(舊分頁擋不住)。
4. 對清單裡每一筆照上面第 5 步處理。回滾期間新建的需求沒有這個欄位，不在清單裡，不需要處理。「取消中」的需求即使被舊分頁核准，取消也不會刪它(`state-changed`)，但它會是沒有附件的已發稿需求，要請提交人與主管確認。
5. **全部處理完，且再查一次是 0 筆**，執行人才宣布恢復，並由主管回覆確認後才恢復審核。若有無法確認而不能處理的，那幾筆要一直留在清單上，**主管不得核准或駁回它們**，直到提交人確認或文件被處理。

### 恢復條件

- 一般回滾：完成「回滾步驟」、最後一次查詢是 0 筆之後，執行人在群組宣布恢復，主管回覆確認。
- 緊急回滾：只有在上面第 5 步成立之後才恢復。
- 恢復後同仁若看到舊/新分頁的錯誤，照「舊分頁遇到時怎麼恢復」處理。

### 回滾步驟

1. Rules：Firebase 主控台 Firestore → 規則 → 版本記錄還原，或在 `215681d` 的內容上重新部署 `firestore:rules`。
2. Hosting：把已經部署過的站台都退回(`ts-mkd`；若方案 A 也部署了 `transcend-design` 就一併退回)。用主控台 Hosting 的版本記錄回復，或用 `215681d` 重新 build 後指定站台部署。
3. Functions：**三個新 callable 不要退、不要刪**(`215681d` 沒有它們，也無法用基準版重部署)；`notifyOnAssign`、`notifyOnReassign` 可以在基準版資料夾用 `--only functions:notifyOnAssign,functions:notifyOnReassign --project team-scheduler-dc7ce` 退回，或保留。
4. 通知同仁重新整理(新分頁遇到舊規則會看到 permission-denied，狀況與上表「新分頁 + 舊規則」相同；首頁可能被瀏覽器快取最多 1 小時，見上)。
5. 再查一次 `pendingAttachments` 大於 0，確認是 0 筆，才進入「恢復條件」。

### 資料相容性

- 修正後建立的需求多一個 `pendingAttachments` 欄位。舊規則的各條更新規則只比對「有變動的欄位」，這個欄位沒變動就不影響舊規則；舊程式碼完全不讀它。
- 新規則在 `attachments` 裡把 `storagePath` 當成選填，沒有改變既有資料的格式，舊資料不需要搬移。

## 附件上限

- 產品上限維持 10 個(`MAX_ATTACHMENT_COUNT = 10`)。新建 → 上傳 → 後端完成：0、1、3、6、7、10 個附件都可完成；11 個在建立時就被規則擋(`pendingAttachments` 最多 10)，後端也拒絕超過 10 個的清單。
- 既有 7~10 個附件的待審核需求仍可編輯、移除、替換(Emulator 實測)。與 `215681d` 的對照見 `docs/firestore-rules-expression-limit.md` 最後一節；
  `215681d` 的規則在 Emulator 上新建需求回填超過 2 筆附件就超過 1000 運算式的上限。這個結果**只在 Emulator 看到，還沒有在正式 Firestore 驗證**。

## 附件沒存完的需求(pendingAttachments)的狀態與處理

附件的完成與取消都由可信後端在 Firestore 交易裡處理，共用同一套狀態判斷(`attachmentLockState`)；Firestore 規則只放行「確實沒有旗標的舊資料或值為 0」。

| 狀態 | 誰能做什麼 |
|---|---|
| 建立後上傳中 | 主管、代理人不能核准/駁回(畫面灰掉；callable 與規則也擋)。提交人在「我的需求」看到「附件上傳中」，不能編輯。客戶端不能自己解鎖，只有後端驗證通過才會歸零。 |
| 後端完成 | 驗證筆數等於建立時宣告的數量、路徑都屬於這筆需求且不重複、Storage 物件都存在且資料夾內沒有多餘檔案、大小合理；大小與下載連結由後端從 Storage 取得，不採用客戶端的值。通過才在交易裡寫入附件並解鎖。重試安全(同一份清單再呼叫回報已完成)。 |
| 上傳失敗 | 頁面呼叫後端取消：先在交易裡取得取消權(之後的回填一律被拒)，再清這次上傳的檔案，最後刪需求。完成其實成功但回應遺失時，取消會被拒(`already-completed`)，這次送出視為成功。 |
| 取消先成功 | 之後另一個分頁的完成回填被拒，檔案與需求都已清掉，不會留下指向已刪檔案的需求。 |
| 完成先成功 | 之後的取消被拒(`already-completed`)，不刪任何檔案。 |
| 清理中斷/部分失敗 | 需求保留為「取消中」，記錄失敗的路徑與次數，不能審核；提交人在「我的需求」按「重試清理並取消」，系統從中斷處繼續；只清屬於這筆需求資料夾的物件，不動別筆需求、既有附件或其他資料夾。 |
| 上傳到一半關閉分頁/斷線 | 需求維持鎖定。超過 10 分鐘後「我的需求」顯示「附件未完成」並出現取消按鈕。**10 分鐘只是畫面提醒與按鈕出現的資格，不是上傳已停止的證據**：就算另一個分頁還在上傳，取消取得取消權後它的回填也會被拒。取消生效後才寫進 Storage 的檔案(舊分頁還在傳)可能殘留為孤兒檔案，這是已知限制(Storage 規則不在這次範圍)；需求文件刪除時 `cleanupOnDelete` 還會再清一次資料夾。 |
| 兩個分頁同時送出 | 各自一筆需求、各自的檔案路徑，互不影響；一個失敗只清自己的檔案。 |
| 兩個分頁同時編輯同一筆 | 存檔時在交易裡比對附件清單，後存的那個會被擋並清掉自己剛上傳的檔案，不覆蓋對方。 |
| 異常旗標(null、字串、負數、小數、超過 10 …) | 核准、駁回、完成、取消一律不放行；只有確實沒有該欄位的舊資料視為相容。 |

## 並行編輯(審核頁)

- 儲存時的比對基準(`base`)是使用者**開始改那個欄位時**看到的原始值，在草稿裡固定，之後即時更新(onSnapshot)不會改掉它；只送使用者真的改了的欄位(改回原始值視為沒改)。初次核准時手動改交期套用同一原則。
- 同一欄位被別人先存：伺服端回報衝突，畫面丟掉該欄位的草稿改顯示最新值，別人的值保留；不同欄位的修改各自保留。
- 核准與事後編輯的授權(帳號、主管/代理人、代理有效期間)與寫入需求在**同一個 Firestore 交易**裡讀取與判斷，每次交易嘗試都用伺服器時間重新判斷：核准進行中代理被撤銷、帳號被停用、或交易重試時代理剛好到期，都以重試時的狀態為準，需求不會被改動。

## 還沒在真實瀏覽器驗證的場景(需要登入帳號)

審核頁與提交頁需要登入，這邊沒有帳號。**已測到的層級**：純函式與前端實際產生的 payload(單元測試)、後端核心函式(Emulator，Firestore + Storage)、真實 Rules 與 Storage 規則下的完整流程與競態(Emulator 整合測試)。**缺少的**：React 畫面本身(沒有元件測試工具，也沒有用兩個瀏覽器分頁實際操作)。部署前請在 Preview 或測試帳號走一遍：

1. planner 新建需求並附 1 / 7 / 10 個附件，成功後「我的需求」顯示正常，主管審核頁可核准。
2. 上傳途中關閉分頁 → 10 分鐘內主管審核頁顯示「附件還在儲存中」且按鈕不可按；超過 10 分鐘後提交人看得到「附件未完成」，按取消後檔案與需求都清掉；故意讓清理失敗時看到「取消中」與「重試清理並取消」。
3. **兩個瀏覽器分頁的並行編輯**：A 開始改交期，B 存了同一欄位，A 收到即時更新後才按儲存 → A 看到衝突提示且 B 的值保留；改不同欄位 → 各自保留；初次核准時手動改交期，提交人之後又改了交期 → 核准被擋要求重新確認。
4. **兩個瀏覽器分頁的取消競態**：分頁 A 上傳中，分頁 B(我的需求)按取消 → A 的完成被拒、需求與檔案清乾淨；A 先完成 → B 的取消被拒、檔案保留。
5. 審核頁核准：缺設計師、交期格式錯誤、設計師被停用的錯誤訊息文字與重新整理流程。
6. 代理人視窗在生效/到期時間點(台北時間 00:00)自動切換按鈕，不重新整理也會更新。
7. 編輯有 7~10 個附件的待審核需求：移除、替換、再新增，以及兩個分頁同時編輯的衝突提示。
8. 舊分頁(部署前就開著、沒重新整理)新建/核准時看到的錯誤訊息，確認使用者看得懂要重新整理(目前只會顯示 permission-denied)；以及用 215681d build 的舊版頁面連 Emulator 的瀏覽器層驗證(見「舊分頁的寫入阻擋」)。
9. 寄信一律用 mock 測過；真實寄信(收件人驗證、CC、公司通知信箱)需要在測試用的 Firebase 專案或測試帳號驗證，不要在正式資料上試。
10. `hosting:ts-mkd` 的篩選結果：Codex 已離線確認只有 `ts-mkd`；實際部署時再看一次輸出。`hosting:transcend-design` 與 `functions:` 範圍的寫法尚未驗證。
11. 回滾流程(暫停通知與主管確認、主控台篩選、各種附件鎖狀態的判讀與處理、確認上傳已停止、卡住需求的清理)沒有在真實資料上走過。
12. `transcend-design` 的實際使用人數、Firebase Auth 授權網域是否含它：沒有權限查，未驗證(見「上線阻擋項」)。
13. 首頁 `/` 的 1 小時快取(`max-age=3600`)在部署後實際造成多少人拿到舊版：需要在真實部署後用一個沒開過的瀏覽器分頁觀察。
14. 後端取消的 Storage 清理與下載連結(帶憑證的網址)在**真實 Cloud Storage** 上的行為：只對 Storage Emulator 測過，Emulator 與正式環境可能有差異。
