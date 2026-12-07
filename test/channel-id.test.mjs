import test from "node:test";
import assert from "node:assert/strict";

import { normalizeChannelId } from "#src/functions";

test("省略 @ 的 handle 會自動補上 @", () => {
  assert.equal(normalizeChannelId("channelname"), "@channelname");
  assert.equal(normalizeChannelId("  channelname  "), "@channelname");
});

test("已帶 @ 的 handle 維持原樣", () => {
  assert.equal(normalizeChannelId("@channelname"), "@channelname");
});

test("UC 開頭的頻道 ID 不會被補上 @", () => {
  const channelId = "UC1234567890abcdefghijkl";
  assert.equal(normalizeChannelId(channelId), channelId);
});

test("空值維持空字串", () => {
  assert.equal(normalizeChannelId(""), "");
  assert.equal(normalizeChannelId(null), "");
  assert.equal(normalizeChannelId(undefined), "");
});
