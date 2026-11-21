import { test } from "node:test";
import assert from "node:assert/strict";

import {
  extractInitialData,
  resolveNotificationTime,
  fetchCrawler,
} from "#src/crawler";
import { parseLockupItem } from "#src/youtube-parser";
import { checkTime, buildSentItemsQuery } from "#src/functions";

// ===== 測試用 YouTube 頁面資料 =====

function lockupItem({ videoId, badgeText, badgeStyle, metadataTexts }) {
  return {
    richItemRenderer: {
      content: {
        lockupViewModel: {
          contentId: videoId,
          contentImage: {
            thumbnailViewModel: {
              image: { sources: [{ url: `https://i.ytimg.com/vi/${videoId}/hq.jpg` }] },
              overlays: [
                {
                  thumbnailBottomOverlayViewModel: {
                    badges: [
                      {
                        thumbnailBadgeViewModel: {
                          text: badgeText,
                          badgeStyle:
                            badgeStyle || "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT",
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
          metadata: {
            lockupMetadataViewModel: {
              title: { content: `title-${videoId}` },
              metadata: {
                contentMetadataViewModel: {
                  metadataRows: [
                    {
                      metadataParts: metadataTexts.map((content) => ({
                        text: { content },
                      })),
                    },
                  ],
                },
              },
            },
          },
        },
      },
    },
  };
}

function buildInitialData(tabIndex, contents) {
  const tabs = [];
  for (let i = 0; i < 6; i++) {
    tabs.push(
      i === tabIndex
        ? { tabRenderer: { content: { richGridRenderer: { contents } } } }
        : { tabRenderer: {} },
    );
  }
  return {
    metadata: {
      channelMetadataRenderer: { ownerUrls: ["http://www.youtube.com/@Tester"] },
    },
    contents: { twoColumnBrowseResultsRenderer: { tabs } },
  };
}

// YouTube A/B 輸出的新格式：資料放在 application/json script，沒有 var 宣告。
function jsonScriptHtml(data) {
  return `<html><body><script nonce="x">var ytDataEl = document.getElementById('yt-initial-data'); if (ytDataEl) {try {window['ytInitialData'] = JSON.parse(ytDataEl.textContent);} catch (e) {}}</script><script id="yt-initial-data" type="application/json" nonce="x">${JSON.stringify(data)}</script></body></html>`;
}

function varScriptHtml(data) {
  return `<html><body><script nonce="x">var ytInitialData = ${JSON.stringify(data)};</script></body></html>`;
}

function fakeFetch(html) {
  return async () => ({
    ok: true,
    status: 200,
    text: async () => html,
    headers: { get: () => null },
  });
}

// ===== 問題一：影片／直播頁偶發「找不到 ytInitialData」 =====

test("extractInitialData - 支援舊格式 var ytInitialData", () => {
  const data = { hello: "world" };
  assert.deepEqual(extractInitialData(varScriptHtml(data), "u"), data);
});

test("extractInitialData - 支援 window[\"ytInitialData\"] = {...} 格式", () => {
  const data = { a: 1 };
  const html = `<script>window["ytInitialData"] = ${JSON.stringify(data)};</script>`;
  assert.deepEqual(extractInitialData(html, "u"), data);
});

test("extractInitialData - 支援 <script id=yt-initial-data type=application/json> 新格式", () => {
  const data = buildInitialData(1, []);
  assert.deepEqual(extractInitialData(jsonScriptHtml(data), "u"), data);
});

test("extractInitialData - 兩種格式都沒有時仍拋出可辨識錯誤", () => {
  assert.throws(
    () => extractInitialData("<html><script>var x = 1;</script></html>", "https://yt/x"),
    /找不到 ytInitialData：https:\/\/yt\/x/,
  );
});

test("fetchCrawler - 影片頁回傳 JSON script 格式時不應被判為失敗", async () => {
  const html = jsonScriptHtml(
    buildInitialData(1, [
      lockupItem({
        videoId: "vid1",
        badgeText: "10:00",
        metadataTexts: ["觀看次數：10次", "1 秒前"],
      }),
    ]),
  );

  const result = await fetchCrawler("https://www.youtube.com/@Tester/", "videos", [], {
    fetchImpl: fakeFetch(html),
    sleepImpl: async () => {},
  });

  assert.equal(result.error, undefined);
  assert.equal(result.channelId, "@Tester");
  assert.deepEqual(result.data.map((item) => item.id), ["vid1"]);
});

// ===== 問題二：直播重複送出 =====

test("buildSentItemsQuery - 爬蟲去重（todayOnly: false）不限制 sentAt", () => {
  assert.deepEqual(buildSentItemsQuery("streams", { todayOnly: false }), {
    type: "streams",
  });
});

test("buildSentItemsQuery - 預設只取今天（供 /stream sent 顯示）", () => {
  const now = new Date(2026, 10, 21, 15, 30);
  const query = buildSentItemsQuery("streams", { now });
  assert.equal(query.type, "streams");
  assert.deepEqual(query.sentAt.$gte, new Date(2026, 10, 21, 0, 0, 0, 0));
});

test("checkTime - 下個月同一天的時間戳不算今天", () => {
  const now = new Date();
  const nextMonthSameDay = new Date(now);
  nextMonthSameDay.setMonth(now.getMonth() + 1, now.getDate());
  // 若下個月沒有同一天（例如 31 號），setMonth 會溢位；此時改用一年後同月同日
  if (nextMonthSameDay.getDate() !== now.getDate()) {
    nextMonthSameDay.setFullYear(now.getFullYear() + 1, now.getMonth(), now.getDate());
  }

  assert.equal(checkTime(Math.floor(now.getTime() / 1000)), true);
  assert.equal(checkTime(Math.floor(nextMonthSameDay.getTime() / 1000)), false);
});

test("parseLockupItem - 已結束直播隱藏觀看數時，仍能取到直播時間", () => {
  const parsed = parseLockupItem(
    lockupItem({
      videoId: "member1",
      badgeText: "1:27:12",
      metadataTexts: ["直播時間：5 天前"],
    }),
    "streams",
  );

  assert.equal(parsed.streamType, "ended");
  assert.equal(parsed.publishedTimeText, "直播時間：5 天前");
  assert.equal(parsed.viewCount, "");
});

test("resolveNotificationTime - 只有直播中才以現在時間代替空白時間", () => {
  assert.equal(
    resolveNotificationTime({ type: "streams", streamType: "live", publishedTimeText: "" }, 100),
    100,
  );
  assert.equal(
    resolveNotificationTime({ type: "streams", streamType: "ended", publishedTimeText: "" }, 100),
    null,
  );
  assert.equal(
    resolveNotificationTime({ type: "streams", streamType: "ended", publishedTimeText: "直播時間：1 小時前" }, 100),
    "直播時間：1 小時前",
  );
  assert.equal(
    resolveNotificationTime({ type: "videos", streamType: "", publishedTimeText: "" }, 100),
    100,
  );
});

test("fetchCrawler - 已送過（含昨天）的直播與無時間的已結束直播不會再次送出", async () => {
  const html = varScriptHtml(
    buildInitialData(3, [
      // 昨天送過、今天仍顯示在頁面上的直播
      lockupItem({
        videoId: "sentYesterday",
        badgeText: "2:00:00",
        metadataTexts: ["觀看次數：1萬次", "直播時間：16 小時前"],
      }),
      // 會員限定：只有直播時間，舊版解析成空字串後被當成「今天」
      lockupItem({
        videoId: "memberOld",
        badgeText: "1:27:12",
        metadataTexts: ["直播時間：5 天前"],
      }),
      // 完全沒有時間資訊的已結束直播
      lockupItem({ videoId: "noTime", badgeText: "30:00", metadataTexts: [] }),
      // 真正新的直播中項目
      lockupItem({
        videoId: "liveNew",
        badgeText: "直播",
        badgeStyle: "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE",
        metadataTexts: ["500 人正在觀看"],
      }),
    ]),
  );

  const sentItems = [{ videoId: "sentYesterday", type: "streams" }];
  const result = await fetchCrawler(
    "https://www.youtube.com/@Tester/",
    "streams",
    sentItems,
    {
      fetchImpl: fakeFetch(html),
      sleepImpl: async () => {},
      addLiveScheduleImpl: async () => {},
    },
  );

  assert.equal(result.error, undefined);
  assert.deepEqual(result.data.map((item) => item.id), ["liveNew"]);
});
