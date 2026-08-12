import mongoose from "mongoose";
import config from "#src/config";

// 連線至 MongoDB
export async function connectDB() {
  try {
    await mongoose.connect(config.MONGODB_URI);
    console.log("MongoDB 連線成功");
  } catch (error) {
    console.error("MongoDB 連線失敗：", error.message);
    process.exit(1);
  }
}

// ===== Schema 定義 =====

// 追蹤的 YouTube 頻道（合併 videosChannels.json + streamsChannels.json）
const channelSchema = new mongoose.Schema(
  {
    channelId: { type: String, required: true },
    type: { type: String, required: true, enum: ["videos", "streams"] },
    last_updated: { type: String, default: "" },
  },
  { timestamps: true },
);

channelSchema.index({ channelId: 1, type: 1 }, { unique: true });

// 已發送的影片/直播紀錄（合併 sendedVideos.json + sendedStreams.json）
const sentItemSchema = new mongoose.Schema({
  videoId: { type: String, required: true },
  type: { type: String, required: true, enum: ["videos", "streams"] },
  title: String,
  link: String,
  thumbnail: String,
  publishedTime: String,
  duration: String,
  viewCount: String,
  channelId: String,
  sentAt: { type: Date, default: Date.now },
});

// 同一個影片在同一種通知類型只應被視為一筆已發送紀錄。
// 若既有正式資料庫存在重複資料，請先人工審核清理後再建立此索引；
// 程式不會自動刪除未知資料。
sentItemSchema.index({ videoId: 1, type: 1 }, { unique: true });
sentItemSchema.index({ sentAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 }); // 7 天後自動清除

// 應用程式狀態（取代 lastTime.json）
const appStateSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: String, required: true },
  updatedAt: { type: Date, default: Date.now },
});

// 直播追蹤排程
const liveScheduleSchema = new mongoose.Schema({
  videoId: { type: String, required: true, unique: true }, // YouTube 影片 ID
  channelId: { type: String, required: true }, // YouTube 頻道 ID
  title: String, // 直播標題
  discordChannelId: { type: String, required: true }, // 發送通知的 Discord 頻道 ID
  requestUserId: String, // 要求追蹤的 Discord 使用者 ID，可選，用於 Tag
  scheduledStartTime: { type: Number, required: true }, // 預計開播的 Unix Timestamp（秒）
  isNotified: { type: Boolean, default: false }, // 是否已通知
  createdAt: { type: Date, default: Date.now },
});

liveScheduleSchema.index({ isNotified: 1, scheduledStartTime: 1 }); // 查詢效能優化
liveScheduleSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 30 * 24 * 60 * 60 },
); // 30 天後自動清除

// 直播通知訂閱使用者
const liveNotificationUserSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true }, // Discord 使用者 ID
  createdAt: { type: Date, default: Date.now },
});

// 爬蟲執行 lease。固定 key 讓多個 Bot instance 也能透過 MongoDB 原子操作互斥。
const crawlLockSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: "crawl" },
    owner: { type: String, required: true },
    leaseUntil: { type: Date, required: true },
  },
  { timestamps: true },
);

// 爬蟲執行紀錄，完成後 30 天由 MongoDB TTL index 清理。
const crawlRunSchema = new mongoose.Schema(
  {
    runId: { type: String, required: true, unique: true },
    source: { type: String, required: true, enum: ["scheduler", "manual"] },
    status: {
      type: String,
      required: true,
      enum: ["running", "success", "partial", "failed", "skipped"],
    },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date },
    durationMs: { type: Number },
    counts: {
      videos: { type: Number, default: 0 },
      streams: { type: Number, default: 0 },
      sent: { type: Number, default: 0 },
    },
    failedChannels: { type: [mongoose.Schema.Types.Mixed], default: [] },
    errorSummary: { type: [String], default: [] },
  },
  { timestamps: true },
);

crawlRunSchema.index(
  { finishedAt: 1 },
  { expireAfterSeconds: 30 * 24 * 60 * 60 },
);

// ===== Model 匯出 =====

export const Channel = mongoose.model("Channel", channelSchema);
export const SentItem = mongoose.model("SentItem", sentItemSchema);
export const AppState = mongoose.model("AppState", appStateSchema);
export const LiveSchedule = mongoose.model("LiveSchedule", liveScheduleSchema);
export const LiveNotificationUser = mongoose.model(
  "LiveNotificationUser",
  liveNotificationUserSchema,
);
export const CrawlLock = mongoose.model("CrawlLock", crawlLockSchema);
export const CrawlRun = mongoose.model("CrawlRun", crawlRunSchema);

export function getMongoConnectionState() {
  const readyState = mongoose.connection.readyState;
  const labels = ["disconnected", "connected", "connecting", "disconnecting"];

  return {
    readyState,
    label: labels[readyState] || "unknown",
    isReady: readyState === 1,
  };
}
