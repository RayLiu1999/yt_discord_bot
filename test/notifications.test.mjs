import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPlainTextBatch,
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

test("純文字通知每個連結一行，並忽略缺少連結的項目", () => {
  assert.equal(
    buildPlainTextBatch([
      { title: "影片 1", link: "https://example.com/1" },
      { title: "沒有連結" },
      { title: "影片 2", link: "https://example.com/2" },
    ]),
    "https://example.com/1\nhttps://example.com/2",
  );
});

test("純文字 batch 保持每批最多五個項目時可正確分批", () => {
  const items = Array.from({ length: 6 }, (_, index) => ({
    title: `影片 ${index}`,
    link: `https://example.com/${index}`,
  }));
  const batches = [items.slice(0, 5), items.slice(5)];

  assert.equal(buildPlainTextBatch(batches[0]).split("\n").length, 5);
  assert.equal(buildPlainTextBatch(batches[1]).split("\n").length, 1);
});
