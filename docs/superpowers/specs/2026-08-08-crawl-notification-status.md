# 爬蟲可靠性、通知品質與狀態監控規格

**日期：** 2026-08-08
**狀態：** Draft → Implementation
**範圍：** 固定一個影片通知頻道與一個直播通知頻道的單一 Discord Bot

## 1. 背景

目前系統使用 MongoDB 保存追蹤頻道與已發送項目，`app.mjs` 每 30 分鐘排程一次爬蟲，也允許透過 `/crawl` 手動執行。YouTube 頁面由 `src/crawler.mjs` 抓取與解析，結果以文字連結發送到 `VIDEO_CHANNEL_ID` 或 `STREAM_CHANNEL_ID`。

本次不引入多伺服器、多通知頻道、Keyv、Redis、Web Dashboard 或新的外部服務；MongoDB 繼續作為主要資料來源。

## 2. 目標

1. 自動排程與手動 `/crawl` 不得同時執行，且單一頻道失敗不能阻塞另一個頻道。
2. YouTube 暫時性網路錯誤可以自動重試，避免短暫錯誤造成漏通知。
3. 影片與直播通知改為清楚的 Discord Embed，並支援固定頻道的關鍵字過濾。
4. 透過 `/status` 看見最近一次爬蟲狀態、目前是否執行中及失敗資訊。
5. 保留現有指令與資料用途，讓預設設定不變時仍可正常工作。

## 3. 非目標

- 不支援多個 Discord 伺服器或動態建立通知頻道。
- 不以 Keyv/Redis 取代 MongoDB。
- 不在本次工作中改寫成完整 YouTube Data API 架構。
- 不新增 Web 管理後台。
- 不改變現有直播訂閱者的通知語意；本次只整理通知可靠性與顯示格式。

## 4. 功能規格

### 4.1 共用爬蟲執行器與執行鎖

排程與 `/crawl` 必須呼叫同一個 `runCrawl(client, options)` 入口。`options.source` 至少包含 `scheduler` 與 `manual`，回傳統一結果：

```js
{
  status: "success" | "partial" | "failed" | "skipped",
  source: "scheduler" | "manual",
  runId: String,
  startedAt: Date,
  finishedAt: Date,
  durationMs: Number,
  counts: { videos: Number, streams: Number, sent: Number },
  failedChannels: Array
}
```

執行鎖要求：

- 使用 MongoDB 原子操作取得鎖，不使用單純的 process-level boolean。
- 鎖必須包含 owner/runId 與過期時間；程序崩潰後可由 lease 過期恢復。
- 已有執行中的工作時，新的呼叫回傳 `skipped`，不可開始第二次抓取。
- 排程仍保留目前的 15 分鐘最小間隔；手動 `/crawl` 只受執行鎖限制，不因上一次排程剛完成而無法手動執行。
- 完成、失敗或未預期例外時都必須釋放鎖。

### 4.2 HTTP timeout、重試與頻道隔離

每個 YouTube 頻道的 request 獨立處理：

- 預設 timeout：15 秒。
- 暫時性網路錯誤、408、429 及 5xx 最多重試 3 次。
- 重試使用 exponential backoff；429 若有 `Retry-After` 則優先遵循。
- 404 維持目前的失效頻道清理行為，不對 404 無限重試。
- 解析錯誤要記錄頻道與 URL，該頻道視為失敗，但不能影響另一個頻道。
- 最終結果要區分 `success`、`partial` 與 `failed`，供 `/status` 顯示。

### 4.3 發送冪等性

為降低重試或部分發送造成的重複通知：

- `SentItem` 的 `{ videoId, type }` 應視為唯一識別。
- 發送批次成功後，立即只標記該批次已成功的項目，不要等所有批次完成才一次寫入。
- 重複寫入要被視為已處理，不應讓整個爬蟲失敗。
- 若正式資料庫已有重複資料，建立 unique index 前需先做資料清理／審核；本次程式碼不得自動刪除未知資料。

### 4.4 Embed 通知

影片與直播仍分別發送到既有兩個環境變數指定的頻道，但訊息格式改為 Embed：

- 標題可點擊並連到 YouTube 影片。
- 顯示縮圖、發布時間、影片長度與觀看數（有資料才顯示）。
- 影片與直播使用不同顏色；直播使用明顯的 LIVE 標示。
- 維持批次發送，單批最多 5 個項目，避免一次訊息過大。
- Embed 建立邏輯必須是可獨立測試的純函式。
- 影片通知不得意外產生 `@everyone` 或其他廣泛 mention。

### 4.5 關鍵字過濾

因為通知頻道固定，第一版以環境變數設定，不新增設定指令或資料表：

```env
VIDEO_INCLUDE_KEYWORDS=
VIDEO_EXCLUDE_KEYWORDS=
STREAM_INCLUDE_KEYWORDS=
STREAM_EXCLUDE_KEYWORDS=
```

規則：

- 空值代表不套用該條件，保持目前全部通知的行為。
- 使用逗號分隔多個關鍵字，讀取時 trim。
- 比對標題，大小寫不敏感。
- 有 exclude 命中時一律排除；有 include 設定時至少命中一個才保留。
- 被排除的 upcoming 直播不建立開播通知排程。
- 過濾判斷必須是純函式並有單元測試。

### 4.6 `/status` 與錯誤監控

新增 `/status` 指令，允許在既有影片或直播通知頻道使用，並以 ephemeral 回覆。至少顯示：

- Discord client 是否 ready。
- MongoDB 連線狀態。
- 目前是否有爬蟲執行中與目前 runId。
- 最近一次執行來源、結果、開始／結束時間與耗時。
- 影片／直播抓取及發送數量。
- 最近失敗頻道與錯誤摘要。
- 連續失敗次數。
- 下一次排程時間（若尚未建立則顯示未知）。

爬蟲執行紀錄至少保存最近 30 天，應包含 runId、source、status、時間、統計、失敗頻道與錯誤摘要。狀態資料不得把 TOKEN、MongoDB URI 或其他 secrets 寫入資料庫或 Discord。

錯誤告警規則：

- 單次暫時性失敗寫入 run record 與 console log。
- 連續失敗或從健康轉為 degraded 時，向既有影片通知頻道發送一次摘要。
- 恢復成功時發送一次恢復通知。
- 不得每分鐘／每次 retry 洗版。

## 5. 設定與相容性

- 未設定任何 keyword 環境變數時，行為等同目前版本。
- 既有 `VIDEO_CHANNEL_ID`、`STREAM_CHANNEL_ID`、`MONGODB_URI` 保持不變。
- `.env.example`、`docker-compose.yml` 與 README 必須同步新增設定說明。
- 不新增 runtime dependency；優先使用 Node 22、discord.js 與 Mongoose 現有能力。
- 新增 Discord 指令後，需在部署時執行 `pnpm run deploy`；測試階段不得自動對正式 Discord API 發出部署請求。

## 6. 驗收條件

- 排程執行期間呼叫 `/crawl` 不會產生第二次抓取或重複通知。
- request timeout、429、5xx 可依規則重試，最終錯誤會出現在狀態結果中。
- 影片頻道失敗時，直播頻道仍可完成抓取與通知，反之亦然。
- Embed 包含標題連結與可用的縮圖／metadata，超過批次上限時會正確分批。
- include／exclude 關鍵字結果符合規則，空設定不改變既有行為。
- `/status` 可在沒有任何歷史紀錄、執行中、成功、partial、failed 等狀態下正常回覆。
- `pnpm test` 通過，且新增純函式與關鍵流程都有測試。
