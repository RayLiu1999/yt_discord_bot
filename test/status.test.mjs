import test from "node:test";
import assert from "node:assert/strict";

import { formatCrawlStatus } from "#src/status";

test("status formatter 在沒有歷史紀錄時仍回傳完整狀態", () => {
  const output = formatCrawlStatus({
    discordReady: true,
    mongoState: { label: "connected" },
    state: { nextCrawlAt: null },
  });

  assert.match(output, /Discord Client：Ready/);
  assert.match(output, /MongoDB：已連線/);
  assert.match(output, /最近結果：無歷史紀錄/);
  assert.match(output, /下一次排程：未知/);
});

test("status formatter 顯示 running、counts、失敗頻道與 lock", () => {
  const output = formatCrawlStatus({
    discordReady: false,
    mongoState: { label: "connected" },
    state: {
      lock: { active: true, runId: "run-1" },
      health: { consecutiveFailures: 2 },
      nextCrawlAt: "2026-08-08T12:30:00.000Z",
      latestRun: {
        source: "scheduler",
        status: "partial",
        startedAt: "2026-08-08T12:00:00.000Z",
        finishedAt: "2026-08-08T12:00:10.000Z",
        durationMs: 10000,
        counts: { videos: 2, streams: 1, sent: 2 },
        failedChannels: [
          { type: "streams", url: "https://youtube.test/channel", error: "HTTP 503" },
        ],
      },
    },
  });

  assert.match(output, /目前執行中：是（runId: run-1）/);
  assert.match(output, /最近結果：部分完成/);
  assert.match(output, /抓取：影片 2、直播 1/);
  assert.match(output, /HTTP 503/);
  assert.match(output, /連續失敗次數：2/);
});
