import {
  Channel,
  SentItem,
  AppState,
  LiveSchedule,
  LiveNotificationUser,
  CrawlLock,
  CrawlRun,
} from "#src/db";
import config from "#src/config";
import { buildPlainTextBatch } from "#src/notifications";

const CRAWL_LOCK_KEY = "crawl";
const DEFAULT_CRAWL_LEASE_MS = 10 * 60 * 1000;

// 延遲函數
function delay(time) {
  return new Promise((resolve) => setTimeout(resolve, time));
}

// 判斷影片是否今天發佈，不是則跳過
function checkTime(time) {
  const now = new Date();
  let timeDiff = "";

  if (isNaN(time)) {
    if (time.includes("小時前") || time.includes("hour")) {
      time = time.replace(/[^0-9]/g, "");
      timeDiff = parseInt(time);
    } else if (time.includes("分鐘前") || time.includes("minute")) {
      time = time.replace(/[^0-9]/g, "");
      timeDiff = parseInt(time) / 60;
    } else if (time.includes("秒前") || time.includes("second")) {
      time = time.replace(/[^0-9]/g, "");
      timeDiff = parseInt(time) / 3600;
    } else {
      return false;
    }
  } else {
    // 需比對完整日期；只比 getDate() 會讓「下個月同一天」的排程（例如免費聊天室）被當成今天。
    const date = new Date(parseInt(time) * 1000);
    if (date.toDateString() !== now.toDateString()) {
      return false;
    }
  }

  if (timeDiff != "") {
    const publishTime = new Date(now.getTime() - timeDiff * 60 * 60 * 1000);
    if (publishTime.getDate() !== now.getDate()) {
      return false;
    }
  }

  return true;
}

// 檢查是否已發送過
function checkIsSended(sendedItems, videoId) {
  for (let item of sendedItems) {
    if (item.videoId == videoId) {
      return true;
    }
  }
  return false;
}

// 發送訊息（回傳是否發送成功，讓呼叫端可以判斷是否要標記為已完成）
async function sendMessage(client, channelId, message) {
  let channel = client.channels.cache.get(channelId);
  if (!channel) {
    // cache 未命中時（例如重啟後尚未快取到），改用 fetch 直接向 API 查詢
    try {
      channel = await client.channels.fetch(channelId);
    } catch (fetchError) {
      addErrorLog("找不到頻道", fetchError);
      return false;
    }
  }
  if (!channel) {
    addErrorLog("找不到頻道");
    return false;
  }
  try {
    await channel.send(message);
    console.log("訊息已發送！-" + new Date().toLocaleString());
    return true;
  } catch (error) {
    addErrorLog("訊息發送失敗：", error);
    return false;
  }
}

// 發送影片（接收陣列參數，不再讀檔）
// 每個 Discord 批次成功後立即保存已發送紀錄，降低程序中途崩潰造成重送的機率。
async function sendVideo(client, videos, channelId, type = "videos") {
  if (!videos || videos.length === 0) {
    console.log("最新影片皆已發送！-" + new Date().toLocaleString());
    return {
      allSucceeded: true,
      sentItems: [],
      failedItems: [],
      notificationFailedItems: [],
      persistenceFailedItems: [],
      batches: 0,
    };
  }

  let allSucceeded = true;
  const uniqueItems = [];
  const seenIds = new Set();

  for (const item of videos) {
    // 原本是依照實際發送的 URL 去重，保留相同格式與行為。
    const link = item?.link;
    if (!link || seenIds.has(link)) continue;
    seenIds.add(link);
    uniqueItems.push(item);
  }

  const sentItems = [];
  const failedItems = [];
  const notificationFailedItems = [];
  const persistenceFailedItems = [];
  let batches = 0;

  // 維持原本格式：每批最多 5 個純文字連結，每個連結一行。
  for (let i = 0; i < uniqueItems.length; i += 5) {
    const batch = uniqueItems.slice(i, i + 5);
    const message = buildPlainTextBatch(batch);
    const sent = await sendMessage(client, channelId, message);
    batches += 1;

    if (sent) {
      sentItems.push(...batch);

      try {
        await addSentItems(batch, type);
      } catch (error) {
        allSucceeded = false;
        failedItems.push(...batch);
        persistenceFailedItems.push(...batch);
        addErrorLog("已發送但保存已發送紀錄失敗", error);
      }
    } else {
      allSucceeded = false;
      failedItems.push(...batch);
      notificationFailedItems.push(...batch);
    }
  }

  return {
    allSucceeded,
    sentItems,
    failedItems,
    notificationFailedItems,
    persistenceFailedItems,
    batches,
  };
}

// 新增錯誤 log（安全處理各種錯誤類型，可額外附上情境說明）
function addErrorLog(context, error) {
  // 只傳一個參數時，維持原本行為：該參數本身就是錯誤內容
  if (arguments.length === 1) {
    error = context;
    context = undefined;
  }

  const prefix = context ? `[錯誤] ${context}` : "[錯誤]";

  if (error instanceof Error) {
    console.error(`${prefix} ${error.message}`);
    if (error.stack) console.error(error.stack);
  } else if (error !== null && error !== undefined) {
    console.error(prefix, JSON.stringify(error, null, 2));
  } else if (context !== undefined) {
    console.error(prefix);
  } else {
    console.error("[錯誤] 收到空的錯誤物件（undefined / null）");
    console.trace(); // 印出呼叫堆疊，方便追蹤來源
  }
}

// ===== 資料庫操作函數 =====

// 正規化 YouTube 頻道識別碼：允許使用者省略 @，
// 已是 @handle 或 UC 開頭的 channel ID 則維持原樣。
const YOUTUBE_CHANNEL_ID_PATTERN = /^UC[\w-]{22}$/;

function normalizeChannelId(input) {
  const value = String(input ?? "").trim();
  if (!value) return value;
  if (value.startsWith("@")) return value;
  if (YOUTUBE_CHANNEL_ID_PATTERN.test(value)) return value;
  return `@${value}`;
}

// 取得頻道清單
async function getChannels(type) {
  return Channel.find({ type }).lean();
}

// 新增頻道
async function addChannel(channelId, type) {
  return Channel.create({ channelId, type });
}

// 移除頻道
async function removeChannel(channelId, type) {
  return Channel.deleteOne({ channelId, type });
}

// 更新頻道最後更新日期
async function updateChannelDate(channelId, type, date) {
  return Channel.updateOne(
    { channelId, type },
    { $set: { last_updated: date } },
  );
}

// 組出已發送項目的查詢條件。todayOnly 供 /video sent、/stream sent 顯示「今日」清單；
// 爬蟲去重需傳 todayOnly: false，看所有仍在 TTL 內的紀錄。
function buildSentItemsQuery(type, { todayOnly = true, now = new Date() } = {}) {
  if (!todayOnly) return { type };

  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  return { type, sentAt: { $gte: todayStart } };
}

// 取得已發送項目
async function getSentItems(type, options) {
  return SentItem.find(buildSentItemsQuery(type, options)).lean();
}

// 批次新增已發送項目
async function addSentItems(items, type) {
  if (!items || items.length === 0) return;

  const uniqueItems = new Map();
  for (const item of items) {
    const videoId = item.id || item.videoId;
    if (!videoId) continue;
    uniqueItems.set(`${videoId}:${type}`, {
      videoId,
      type,
      title: item.title,
      link: item.link,
      thumbnail: item.pic || item.thumbnail,
      publishedTime: item.time || item.publishedTime,
      duration: item.duration,
      viewCount: item.views || item.viewCount,
      channelId: item.channelId,
    });
  }

  const operations = [...uniqueItems.values()].map((doc) => ({
    updateOne: {
      filter: { videoId: doc.videoId, type: doc.type },
      update: { $setOnInsert: doc },
      upsert: true,
    },
  }));

  if (operations.length === 0) return;

  try {
    return await SentItem.bulkWrite(operations, { ordered: false });
  } catch (error) {
    // 多個 instance 同時 upsert 時，unique index 可能回報 duplicate key；
    // 該項目已被視為處理完成，不應讓整輪爬蟲失敗。
    if (
      error?.code === 11000 ||
      error?.writeErrors?.every?.((item) => item.code === 11000)
    ) {
      return { duplicateKeysHandled: true };
    }
    throw error;
  }
}

// 取得應用程式狀態
async function getAppState(key) {
  const doc = await AppState.findOne({ key }).lean();
  return doc ? doc.value : null;
}

// 設定應用程式狀態
async function setAppState(key, value) {
  return AppState.findOneAndUpdate(
    { key },
    { $set: { value, updatedAt: new Date() } },
    { upsert: true },
  );
}

// ===== 爬蟲 lease lock 與 run record =====

async function acquireCrawlLock(
  owner,
  leaseMs = DEFAULT_CRAWL_LEASE_MS,
  now = new Date(),
) {
  const leaseUntil = new Date(now.getTime() + leaseMs);

  try {
    const lock = await CrawlLock.findOneAndUpdate(
      {
        key: CRAWL_LOCK_KEY,
        $or: [
          { leaseUntil: { $lte: now } },
          { leaseUntil: { $exists: false } },
        ],
      },
      {
        $set: { owner, leaseUntil },
        $setOnInsert: { key: CRAWL_LOCK_KEY },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();

    return lock?.owner === owner ? lock : null;
  } catch (error) {
    // 兩個 instance 同時建立固定 key 時，只有一個應成功；另一個視為 busy。
    if (error?.code === 11000) return null;
    throw error;
  }
}

async function releaseCrawlLock(owner) {
  return CrawlLock.deleteOne({ key: CRAWL_LOCK_KEY, owner });
}

async function getCrawlLockState(now = new Date()) {
  const lock = await CrawlLock.findOne({ key: CRAWL_LOCK_KEY }).lean();
  if (!lock) {
    return { active: false, runId: null, leaseUntil: null };
  }

  const leaseUntil = lock.leaseUntil ? new Date(lock.leaseUntil) : null;
  const active = Boolean(leaseUntil && leaseUntil.getTime() > now.getTime());
  return {
    active,
    runId: active ? lock.owner : null,
    leaseUntil: leaseUntil?.toISOString() || null,
  };
}

async function createCrawlRun(data) {
  return CrawlRun.create({
    ...data,
    status: data.status || "running",
    counts: data.counts || { videos: 0, streams: 0, sent: 0 },
    failedChannels: data.failedChannels || [],
    errorSummary: data.errorSummary || [],
  });
}

async function finishCrawlRun(runId, data) {
  return CrawlRun.findOneAndUpdate(
    { runId },
    {
      $set: {
        status: data.status,
        finishedAt: data.finishedAt,
        durationMs: data.durationMs,
        counts: data.counts,
        failedChannels: data.failedChannels || [],
        errorSummary: data.errorSummary || [],
      },
    },
    { new: true },
  ).lean();
}

async function getLatestCrawlRun() {
  return CrawlRun.findOne({}).sort({ startedAt: -1 }).lean();
}

function parseJsonState(value, fallback = null) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function getCurrentCrawlState() {
  const [lock, latestRun, healthValue, nextCrawlAt] = await Promise.all([
    getCrawlLockState(),
    getLatestCrawlRun(),
    getAppState("crawlHealth"),
    getAppState("nextCrawlAt"),
  ]);

  return {
    lock,
    latestRun,
    health: parseJsonState(healthValue, null),
    nextCrawlAt,
  };
}

// 檢查並移除超過 3 個月未更新的頻道
async function checkAndRemoveInactiveChannels(client) {
  console.log("開始檢查並移除超過 3 個月未更新的頻道...");
  const THREE_MONTHS = 90 * 24 * 60 * 60 * 1000;
  const now = new Date();

  // 檢查影片頻道
  const videoChannels = await getChannels("videos");
  for (const channel of videoChannels) {
    if (!channel.last_updated) continue; // 若無記錄則跳過（可能是新加入）

    const lastDate = new Date(channel.last_updated);

    if (isNaN(lastDate.getTime())) continue;
    if (now - lastDate > THREE_MONTHS) {
      await removeChannel(channel.channelId, "videos");
      const msg = `[自動清理] 移除超過 3 個月未更新的影片頻道：${channel.channelId} (最後更新：${channel.last_updated})`;
      console.log(msg);
      await sendMessage(client, config.VIDEO_CHANNEL_ID, msg);
    }
  }

  // 檢查直播頻道
  const streamChannels = await getChannels("streams");
  for (const channel of streamChannels) {
    if (!channel.last_updated) continue;

    const lastDate = new Date(channel.last_updated);
    if (isNaN(lastDate.getTime())) continue;

    if (now - lastDate > THREE_MONTHS) {
      await removeChannel(channel.channelId, "streams");
      const msg = `[自動清理] 移除超過 3 個月未更新的直播頻道：${channel.channelId} (最後更新：${channel.last_updated})`;
      console.log(msg);
      await sendMessage(client, config.STREAM_CHANNEL_ID, msg);
    }
  }
}

// ===== 直播排程相關函數 =====

// 新增直播排程（若已存在則更新開播時間）
async function addLiveSchedule(data) {
  return LiveSchedule.findOneAndUpdate(
    { videoId: data.videoId },
    {
      $set: {
        channelId: data.channelId,
        title: data.title,
        discordChannelId: data.discordChannelId,
        scheduledStartTime: data.scheduledStartTime,
      },
      $setOnInsert: {
        isNotified: false,
        createdAt: new Date(),
      },
    },
    { upsert: true, new: true },
  );
}

// 取得所有待通知的直播排程（時間已到且尚未通知）
async function getPendingLiveSchedules() {
  const nowSeconds = Math.floor(Date.now() / 1000);
  return LiveSchedule.find({
    isNotified: false,
    scheduledStartTime: { $lte: nowSeconds },
  }).lean();
}

// 標記直播排程為已通知
async function markLiveScheduleNotified(videoId) {
  return LiveSchedule.updateOne({ videoId }, { $set: { isNotified: true } });
}

// 切換直播通知訂閱（開啟/關閉）
async function toggleLiveNotification(userId) {
  const existing = await LiveNotificationUser.findOne({ userId });
  if (existing) {
    await LiveNotificationUser.deleteOne({ userId });
    return false; // 代表目前狀態：已關閉
  } else {
    await LiveNotificationUser.create({ userId });
    return true; // 代表目前狀態：已開啟
  }
}

// 取得所有有開啟通知訂閱的使用者 ID
async function getAllSubscribedUsers() {
  const users = await LiveNotificationUser.find({}).lean();
  return users.map((u) => u.userId);
}

// 發送直播開始通知到 Discord（包含 Tag 訂閱者）
// 回傳是否發送成功，呼叫端應依此判斷是否要標記為已通知
async function sendLiveNotification(client, schedule) {
  const videoUrl = `https://www.youtube.com/watch?v=${schedule.videoId}`;

  // 取得所有訂閱者
  const subscribedUsers = await getAllSubscribedUsers();

  // 組裝 Tag 字串（例如：<@123> <@456> ）
  const tagsStr = subscribedUsers.map((id) => `<@${id}>`).join(" ");
  const userTagPrefix = tagsStr ? `${tagsStr} ` : "";

  const message = `🔴 **直播開始啦！**\n${userTagPrefix}${schedule.title || "直播"}\n${videoUrl}`;

  // 以目前設定為準，讓既有尚未開播的排程也會改送到新頻道。
  return sendMessage(
    client,
    config.LIVE_NOTIFICATION_CHANNEL_ID || schedule.discordChannelId,
    message,
  );
}

export {
  delay,
  checkTime,
  checkIsSended,
  sendMessage,
  sendVideo,
  addErrorLog,
  normalizeChannelId,
  getChannels,
  addChannel,
  removeChannel,
  updateChannelDate,
  buildSentItemsQuery,
  getSentItems,
  addSentItems,
  getAppState,
  setAppState,
  acquireCrawlLock,
  releaseCrawlLock,
  getCrawlLockState,
  createCrawlRun,
  finishCrawlRun,
  getLatestCrawlRun,
  getCurrentCrawlState,
  checkAndRemoveInactiveChannels,
  addLiveSchedule,
  getPendingLiveSchedules,
  markLiveScheduleNotified,
  toggleLiveNotification,
  getAllSubscribedUsers,
  sendLiveNotification,
};
