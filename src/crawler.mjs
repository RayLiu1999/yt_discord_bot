import fetch from "node-fetch";
import * as cheerio from "cheerio";

import {
  checkIsSended,
  checkTime,
  addErrorLog,
  sendMessage,
  sendVideo,
  getChannels,
  getSentItems,
  updateChannelDate,
  removeChannel,
  checkAndRemoveInactiveChannels,
  addLiveSchedule,
} from "#src/functions";
import { parsePageVideos } from "#src/youtube-parser";
import { fetchWithRetry } from "#src/http-retry";
import { matchesKeywordFilter } from "#src/notifications";
import config from "#src/config";

const YT_DOMAIN = "https://www.youtube.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36";

function getKeywordFilter(type) {
  if (type === "streams") {
    return {
      include: config.STREAM_INCLUDE_KEYWORDS,
      exclude: config.STREAM_EXCLUDE_KEYWORDS,
    };
  }

  return {
    include: config.VIDEO_INCLUDE_KEYWORDS,
    exclude: config.VIDEO_EXCLUDE_KEYWORDS,
  };
}

function makeFailure({ type, url, channelId, error }) {
  return {
    type,
    url,
    channelId: channelId || null,
    error: error?.message || String(error || "未知錯誤"),
  };
}

const INLINE_INITIAL_DATA_PATTERN =
  /(?:var\s+ytInitialData|window\[["']ytInitialData["']\])\s*=\s*(?=\{)/;

/**
 * 從頻道頁 HTML 取出 ytInitialData。YouTube 會 A/B 交替輸出兩種格式：
 * 1. `<script>var ytInitialData = {...};</script>`（舊格式，也可能是 window["ytInitialData"] = {...}）
 * 2. `<script id="yt-initial-data" type="application/json">{...}</script>`，
 *    再由 `window['ytInitialData'] = JSON.parse(...)` 讀取（HTTP 200，但沒有 var 宣告）
 * 只認得格式 1 時，格式 2 會被誤判為「找不到 ytInitialData」而讓整輪爬蟲降級。
 */
export function extractInitialData(html, url) {
  const $ = cheerio.load(html);

  const jsonScript = $("script#yt-initial-data").first();
  if (jsonScript.length > 0) {
    const jsonText = (jsonScript.text() || "").trim();
    if (jsonText) return JSON.parse(jsonText);
  }

  const scriptElement = $("script").filter(function () {
    return INLINE_INITIAL_DATA_PATTERN.test($(this).html() || "");
  });
  const script = scriptElement.first().html();

  if (!script) {
    throw new Error(`找不到 ytInitialData：${url}`);
  }

  const match = script.match(INLINE_INITIAL_DATA_PATTERN);
  const jsonText = script
    .slice(match.index + match[0].length)
    .replace(/;\s*$/, "");
  return JSON.parse(jsonText);
}

/**
 * 決定用來判斷「是否為今天」的時間值；回傳 null 代表不應通知。
 * 只有「直播中」本來就沒有發布時間，才以現在時間代替；
 * 已結束的直播若拿不到時間，不能當成今天，否則每輪都會被重新送出。
 */
export function resolveNotificationTime(
  { type, streamType, publishedTimeText },
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  if (publishedTimeText) return publishedTimeText;
  if (type === "streams" && streamType !== "live") return null;
  return nowSeconds;
}

/**
 * 抓取單一頻道。所有頻道各自處理 request、解析與錯誤，避免一個失敗中斷另一個。
 */
export async function fetchCrawler(
  url,
  type,
  sentItems,
  {
    client,
    fetchImpl = fetch,
    sleepImpl,
    timeoutMs,
    maxRetries,
    baseDelayMs,
    removeChannelImpl = removeChannel,
    sendMessageImpl = sendMessage,
    addLiveScheduleImpl = addLiveSchedule,
  } = {},
) {
  const fetchUrl = `${url}${type}`;
  let channelId;

  try {
    const response = await fetchWithRetry(fetchUrl, {
      fetchImpl,
      sleepImpl,
      timeoutMs,
      maxRetries,
      baseDelayMs,
      fetchOptions: {
        method: "GET",
        headers: {
          "User-Agent": USER_AGENT,
          "Accept-Language": "zh-TW,zh;q=0.9",
        },
      },
    });

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      addErrorLog(`[HTTP 錯誤] ${fetchUrl} 回應狀態碼：${response.status}`);

      // 404 維持既有失效頻道清理行為，且不進入 retry。
      if (response.status === 404) {
        channelId = new URL(url).pathname.replaceAll("/", "");
        await removeChannelImpl(channelId, type);
        if (client) {
          await sendMessageImpl(
            client,
            config.VIDEO_CHANNEL_ID,
            `移除頻道: ${fetchUrl}`,
          );
        }
      }

      return {
        type,
        error: true,
        url: fetchUrl,
        failure: makeFailure({ type, url: fetchUrl, channelId, error }),
      };
    }

    const jsonData = extractInitialData(await response.text(), fetchUrl);
    const parsedPage = parsePageVideos(jsonData, type);
    channelId = parsedPage.channelID;
    const crawlerResults = [];
    const keywordFilter = getKeywordFilter(type);

    for (const parsed of parsedPage.items) {
      const {
        videoId,
        title: videoTitle,
        thumbnail: videoThumbnail,
        publishedTimeText: videoPublishedTime,
        duration: videoDuration,
        viewCount: videoViewCount,
        streamType,
        scheduledStartTime,
      } = parsed;

      if (!matchesKeywordFilter(videoTitle, keywordFilter)) continue;

      const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;

      if (type === "streams" && streamType === "upcoming") {
        if (scheduledStartTime === null) {
          addErrorLog(
            `[直播排程] 無法解析排程時間，略過：${videoTitle} (${videoId})`,
          );
          continue;
        }

        // 過濾已在上方完成，因此被排除的 upcoming 不會建立排程。
        try {
          await addLiveScheduleImpl({
            videoId,
            channelId,
            title: videoTitle,
            discordChannelId: config.LIVE_NOTIFICATION_CHANNEL_ID,
            scheduledStartTime,
          });
          console.log(`[直播排程] 已新增/更新：${videoTitle} (${videoId})`);
        } catch (scheduleError) {
          addErrorLog(`[直播排程] 儲存失敗：${scheduleError.message}`);
        }
      }

      if (checkIsSended(sentItems, videoId)) continue;

      const notificationTime = resolveNotificationTime({
        type,
        streamType,
        publishedTimeText: videoPublishedTime,
      });
      if (notificationTime === null || !checkTime(notificationTime)) {
        continue;
      }

      crawlerResults.push({
        id: videoId,
        title: videoTitle,
        link: videoUrl,
        pic: videoThumbnail,
        time: videoPublishedTime || "直播中",
        duration: videoDuration || "無",
        views: videoViewCount,
        channelId,
      });
    }

    return { type, data: crawlerResults, channelId, url: fetchUrl };
  } catch (error) {
    addErrorLog(`[爬蟲錯誤] ${fetchUrl} 抓取或解析失敗：`, error);
    return {
      type,
      error: true,
      url: fetchUrl,
      failure: makeFailure({ type, url: fetchUrl, channelId, error }),
    };
  }
}

/**
 * 執行一次不含 lease 的爬蟲核心；外層由 crawl-runner 統一管理 lock 與 run record。
 */
export async function execute(client, options = {}) {
  console.log("開始爬蟲...");

  await checkAndRemoveInactiveChannels(client);

  const videosChannels = await getChannels("videos");
  const streamsChannels = await getChannels("streams");
  // 去重必須看所有仍保留（TTL 7 天）的已發送紀錄，不能只看今天：
  // SentItem 以 { videoId, type } upsert，重送時不會刷新 sentAt，
  // 只看今天會讓昨天送過、今天仍符合條件的直播每輪都被重送。
  const sendedVideos = await getSentItems("videos", { todayOnly: false });
  const sendedStreams = await getSentItems("streams", { todayOnly: false });

  if (videosChannels.length === 0) {
    await sendMessage(client, config.VIDEO_CHANNEL_ID, "影片頻道清單為空");
  }
  if (streamsChannels.length === 0) {
    await sendMessage(client, config.STREAM_CHANNEL_ID, "直播頻道清單為空");
  }

  const jobs = [
    ...videosChannels.map((item) => ({
      url: `${YT_DOMAIN}/${item.channelId}/`,
      type: "videos",
      sentItems: sendedVideos,
    })),
    ...streamsChannels.map((item) => ({
      url: `${YT_DOMAIN}/${item.channelId}/`,
      type: "streams",
      sentItems: sendedStreams,
    })),
  ];

  const results = await Promise.all(
    jobs.map((job) => fetchCrawler(job.url, job.type, job.sentItems, {
      client,
      ...options,
    })),
  );

  const videosInfo = [];
  const streamsInfo = [];
  const failedChannels = [];
  const errorSummary = [];

  for (const result of results) {
    if (result.error) {
      failedChannels.push(result.failure);
      errorSummary.push(`${result.failure.type}: ${result.failure.error}`);
      continue;
    }

    if (result.type === "videos") videosInfo.push(...result.data);
    if (result.type === "streams") streamsInfo.push(...result.data);
  }

  const now = new Date();
  const dateStr = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()}`;

  for (const item of videosInfo) {
    await updateChannelDate(item.channelId, "videos", dateStr);
  }
  for (const item of streamsInfo) {
    await updateChannelDate(item.channelId, "streams", dateStr);
  }

  let sent = 0;

  for (const [items, channelId, itemType, label] of [
    [videosInfo, config.VIDEO_CHANNEL_ID, "videos", "影片"],
    [streamsInfo, config.STREAM_CHANNEL_ID, "streams", "直播"],
  ]) {
    if (items.length === 0) {
      console.log(`爬蟲結束，無新${label}`);
      continue;
    }

    const sendResult = await sendVideo(client, items, channelId, itemType);
    sent += sendResult.sentItems.length;

    if (sendResult.sentItems.length > 0) {
      console.log(`本日${label}已儲存！`);
    }

    if (sendResult.notificationFailedItems.length > 0) {
      failedChannels.push({
        type: `${itemType}-notification`,
        channelId,
        url: channelId,
        error: "Discord 訊息發送失敗",
      });
      errorSummary.push(`${itemType}: Discord 訊息發送失敗`);
      addErrorLog(`本日${label}發送部分失敗，下次將重試未成功項目`);
    }

    if (sendResult.persistenceFailedItems.length > 0) {
      failedChannels.push({
        type: `${itemType}-persistence`,
        channelId,
        url: channelId,
        error: "已發送但保存已發送紀錄失敗",
      });
      errorSummary.push(`${itemType}: 已發送但保存紀錄失敗`);
    }
  }

  console.log("爬蟲結束！");

  return {
    attemptedChannels: jobs.length,
    counts: {
      videos: videosInfo.length,
      streams: streamsInfo.length,
      sent,
    },
    failedChannels,
    errorSummary,
  };
}

export default execute;
