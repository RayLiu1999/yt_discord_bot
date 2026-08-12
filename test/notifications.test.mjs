import test from "node:test";
import assert from "node:assert/strict";

import {
  buildVideoEmbed,
  buildVideoEmbedBatch,
  matchesKeywordFilter,
  parseKeywordList,
} from "#src/notifications";

test("parseKeywordList 會 trim 並忽略空值", () => {
  assert.deepEqual(parseKeywordList("  foo, bar ,,baz  "), [
    "foo",
    "bar",
    "baz",
  ]);
});

test("keyword filter 支援 include、exclude 與大小寫不敏感", () => {
  const filter = { include: ["公告", "live"], exclude: ["測試"] };

  assert.equal(matchesKeywordFilter("本週公告", filter), true);
  assert.equal(matchesKeywordFilter("Official LIVE now", filter), true);
  assert.equal(matchesKeywordFilter("本週公告（測試）", filter), false);
  assert.equal(matchesKeywordFilter("一般影片", filter), false);
  assert.equal(matchesKeywordFilter("任何影片", {}), true);
});

test("video / stream embed 包含連結、縮圖與可用 metadata", () => {
  const video = buildVideoEmbed(
    {
      title: "新影片",
      link: "https://www.youtube.com/watch?v=abc",
      pic: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
      time: "1710000000",
      duration: "10:20",
      views: "1,234",
    },
    "videos",
  );
  const stream = buildVideoEmbed(
    {
      title: "直播",
      link: "https://www.youtube.com/watch?v=live",
    },
    "streams",
  );

  assert.equal(video.title, "新影片");
  assert.equal(video.url, "https://www.youtube.com/watch?v=abc");
  assert.equal(video.thumbnail.url.includes("hqdefault"), true);
  assert.equal(video.fields.length, 2);
  assert.match(stream.title, /LIVE/);
  assert.equal(stream.url, "https://www.youtube.com/watch?v=live");
});

test("embed batch 保持每批最多五個項目時可正確分批", () => {
  const items = Array.from({ length: 6 }, (_, index) => ({
    title: `影片 ${index}`,
    link: `https://example.com/${index}`,
  }));
  const batches = [items.slice(0, 5), items.slice(5)];

  assert.equal(buildVideoEmbedBatch(batches[0], "videos").length, 5);
  assert.equal(buildVideoEmbedBatch(batches[1], "videos").length, 1);
});
