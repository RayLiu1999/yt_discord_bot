# 爬蟲可靠性、通知品質與狀態監控實作計畫

> 對應規格：`docs/superpowers/specs/2026-08-08-crawl-notification-status.md`

## 實作原則

- 先建立共用爬蟲執行入口，再把排程與手動指令接上，避免兩套流程逐漸分叉。
- MongoDB 是唯一持久化來源；不引入 Keyv、Redis 或額外 queue service。
- 固定使用 `VIDEO_CHANNEL_ID` 與 `STREAM_CHANNEL_ID`，不擴充成多頻道訂閱模型。
- 純邏輯（retry 判斷、keyword filter、Embed payload、status formatting）先獨立，方便用 Node 內建 `node:test` 測試。
- 每完成一個階段就執行測試，避免三項功能一起改完才排錯。

## Phase 0：基線與文件

- [x] 完成規格文件。
- [x] 完成實作計畫。
- [ ] 確認工作樹沒有未預期的使用者修改。
- [ ] 記錄目前 `pnpm test` 基線結果。

## Phase 1：爬蟲執行控制與重試

### 1.1 資料模型與狀態 API

修改 `src/db.mjs`：

- 新增爬蟲 lock 的 schema／model，包含固定 key、owner、lease expiry 與 timestamps。
- 新增爬蟲 run record schema／model，保存 source、status、統計、失敗頻道、錯誤與時間。
- run record 建立 TTL index，保留 30 天。
- 確認 `SentItem` 的 compound index 與程式端去重策略不會讓重試中斷。

修改 `src/functions.mjs` 或新增專用模組：

- `acquireCrawlLock()`
- `releaseCrawlLock()`
- `createCrawlRun()`／`finishCrawlRun()`
- `getLatestCrawlRun()`／`getCurrentCrawlState()`

lock 取得必須是 MongoDB 原子操作，並處理 stale lease 與 duplicate-key race。

### 1.2 統一執行器

新增 `runCrawl(client, { source })` 或等價模組：

- 產生 runId。
- 取得 lock；取得不到就回傳 `skipped`。
- 建立 run record。
- 呼叫現有 crawler 核心邏輯。
- 以 `try/finally` 完成 run record 並釋放 lock。
- 回傳可供 `/crawl` 與 `/status` 使用的摘要。

將 `app.mjs` 的排程和 `commands/crawl.mjs` 改為呼叫同一個入口。排程設定下一個 timeout 時同步保存 `nextCrawlAt`。

### 1.3 request timeout 與 retry

修改 `src/crawler.mjs`：

- 把 fetch request 抽成可測試 helper。
- 使用 `AbortController` 或 Node 22 的 timeout signal。
- 將 retryable status 與 delay 計算抽成純函式。
- 每個頻道獨立回傳結果；保留成功結果並收集失敗結果。
- 不對 404 做重試；維持目前失效頻道清理行為。

### 1.4 部分發送的冪等性

- 將 `sendVideo` 調整為以批次回傳成功項目。
- 每個成功批次立即寫入 `SentItem`。
- 重複項目視為已處理，不能因 duplicate-key 讓整輪失敗。
- 保持直播排程與既有影片／直播去重邏輯相容。

### 1.5 Phase 1 測試

新增或修改測試：

- lock 未被佔用、已被佔用、lease 過期。
- retryable status、non-retryable status、最大重試次數。
- timeout 會進入重試或失敗結果。
- 一個頻道失敗時另一個頻道結果仍保留。
- 執行器在成功、失敗、例外與 skipped 時都會釋放／更新狀態。

## Phase 2：Embed 與關鍵字過濾

### 2.1 設定

修改：

- `src/config.mjs`
- `.env.example`
- `docker-compose.yml`
- `README.md`

加入四個 keyword 設定，解析成 trim 後的陣列；空值為空陣列。

### 2.2 純函式通知模組

新增 `src/notifications.mjs`（或清楚等價的檔案）：

- `parseKeywordList(value)`
- `matchesKeywordFilter(title, filter)`
- `buildVideoEmbed(item, type)`
- `buildVideoEmbedBatch(items, type)`

Embed builder 不應直接碰 Discord client；實際發送由既有 `sendMessage`／發送 helper 負責。

### 2.3 接入 crawler

- 在建立 upcoming live schedule 前套用 stream filter。
- 影片與直播通知改用 Embed batch。
- 保持每批最多 5 筆。
- 缺少 thumbnail、duration 或 view count 時優雅省略欄位。
- 失敗頻道告警仍使用既有影片通知頻道，避免增加新的環境變數。

### 2.4 Phase 2 測試

- 空 include／exclude 不過濾。
- include 至少命中一個才通過。
- exclude 命中時排除。
- 大小寫與空白處理。
- video／stream Embed 顏色、標題 URL、縮圖與 optional fields。
- Embed batch 的分批數量。

## Phase 3：`/status` 與監控

### 3.1 狀態查詢

新增 `commands/status.mjs`：

- 使用 `SlashCommandBuilder` 建立 `/status`。
- 允許在兩個固定通知頻道使用。
- 使用 ephemeral reply。
- 顯示 Discord ready、MongoDB ready、lock、最新 run、統計與失敗摘要。

新增 status formatter 純函式，避免把格式化邏輯寫在 command handler 裡。

### 3.2 App 整合

修改 `app.mjs`：

- 把 `status` 加入 command channel map。
- 排程建立 timeout 時寫入 `nextCrawlAt`。
- 保留既有未處理錯誤處理。
- 必要時將 `/crawl` 回覆改為摘要：成功、partial、failed 或 skipped。

### 3.3 告警去重

- 以最新 run 與連續失敗狀態判斷是否要發告警。
- 健康 → degraded 只告警一次。
- degraded → healthy 發送恢復訊息。
- 單次 retry 不發 Discord 告警。

### 3.4 Phase 3 測試

- status formatter 覆蓋無紀錄、執行中、成功、partial、failed。
- `/status` 讀不到資料時仍能回覆可理解的訊息。
- 告警 transition 不重複發送。
- `/crawl` 對 skipped 與各種完成狀態回覆正確文字。

## Phase 4：驗證與交付

- [ ] 執行 `pnpm test`。
- [ ] 檢查 `pnpm-lock.yaml` 沒有不必要的新依賴。
- [ ] 檢查 `README.md`、`.env.example` 與 `docker-compose.yml` 一致。
- [ ] 執行靜態搜尋，確認所有排程／手動爬蟲入口都經過共用 lock。
- [ ] 檢查 secrets 不會出現在 log、run record 或 Discord 回覆。
- [ ] 以 mock／fixture 驗證，不自動呼叫正式 YouTube 或 Discord API。
- [ ] 交付後由使用者決定何時執行 `pnpm run deploy` 更新 `/status` 指令。

## 預期變更檔案

```text
src/db.mjs
src/config.mjs
src/crawler.mjs
src/functions.mjs
src/notifications.mjs             # new
src/crawl-runner.mjs              # new，若實作需要拆出
commands/crawl.mjs
commands/status.mjs               # new
app.mjs
.env.example
docker-compose.yml
README.md
test/crawl-runner.test.mjs        # new
test/notifications.test.mjs       # new
test/status.test.mjs              # new
```
