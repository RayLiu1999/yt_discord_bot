import { test } from "node:test";
import assert from "node:assert/strict";

import { extractInitialData, fetchCrawler } from "#src/crawler";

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
