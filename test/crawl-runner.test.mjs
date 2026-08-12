import test from "node:test";
import assert from "node:assert/strict";

import {
  determineCrawlStatus,
  getHealthTransition,
  runCrawl,
} from "#src/crawl-runner";

function dependencies(overrides = {}) {
  const calls = [];
  const base = {
    acquireCrawlLock: async (runId) => {
      calls.push(["acquire", runId]);
      return { owner: runId };
    },
    releaseCrawlLock: async (runId) => calls.push(["release", runId]),
    createCrawlRun: async (data) => calls.push(["create", data]),
    finishCrawlRun: async (runId, data) => calls.push(["finish", runId, data]),
    setAppState: async (key, value) => calls.push(["state", key, value]),
    getAppState: async () => null,
    sendMessage: async () => true,
    addErrorLog: (...args) => calls.push(["error", ...args]),
    crawl: async () => ({
      attemptedChannels: 2,
      counts: { videos: 1, streams: 2, sent: 3 },
      failedChannels: [],
      errorSummary: [],
    }),
  };

  return { calls, ...base, ...overrides };
}

test("status 判斷可區分 success、partial、failed", () => {
  assert.equal(determineCrawlStatus({ attemptedChannels: 2 }), "success");
  assert.equal(
    determineCrawlStatus({ attemptedChannels: 2, failedChannels: [{}] }),
    "partial",
  );
  assert.equal(
    determineCrawlStatus({ attemptedChannels: 1, failedChannels: [{}] }),
    "failed",
  );
});

test("runCrawl 成功時建立/完成 run 並釋放 lock", async () => {
  const deps = dependencies();
  const result = await runCrawl({}, { source: "manual", dependencies: deps });

  assert.equal(result.status, "success");
  assert.deepEqual(result.counts, { videos: 1, streams: 2, sent: 3 });
  assert.equal(deps.calls.some(([name]) => name === "create"), true);
  assert.equal(deps.calls.some(([name]) => name === "finish"), true);
  assert.equal(deps.calls.some(([name]) => name === "release"), true);
});

test("已有 lock 時回傳 skipped 且不啟動 crawler", async () => {
  let crawled = false;
  const deps = dependencies({
    acquireCrawlLock: async () => null,
    crawl: async () => {
      crawled = true;
    },
  });
  const result = await runCrawl({}, { dependencies: deps });

  assert.equal(result.status, "skipped");
  assert.equal(crawled, false);
  assert.equal(deps.calls.some(([name]) => name === "release"), false);
});

test("crawler 例外時仍回傳 failed 並釋放 lock", async () => {
  const deps = dependencies({
    crawl: async () => {
      throw new Error("fixture failure");
    },
  });
  const result = await runCrawl({}, { dependencies: deps });

  assert.equal(result.status, "failed");
  assert.deepEqual(result.errorSummary, ["fixture failure"]);
  assert.equal(deps.calls.some(([name]) => name === "release"), true);
});

test("健康狀態只在 healthy/degraded transition 告警，恢復時發送 recovery", () => {
  const degraded = getHealthTransition(null, "failed");
  const repeated = getHealthTransition(degraded.state, "partial");
  const recovered = getHealthTransition(repeated.state, "success");

  assert.equal(degraded.shouldAlert, true);
  assert.equal(repeated.shouldAlert, false);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.shouldAlert, true);
});
