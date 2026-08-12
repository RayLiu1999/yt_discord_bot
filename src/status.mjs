const STATUS_LABELS = Object.freeze({
  running: "執行中",
  success: "成功",
  partial: "部分完成",
  failed: "失敗",
  skipped: "跳過",
});

const MONGO_LABELS = Object.freeze({
  connected: "已連線",
  connecting: "連線中",
  disconnecting: "中斷中",
  disconnected: "未連線",
});

function formatDate(value) {
  if (!value) return "未知";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知" : date.toLocaleString("zh-TW");
}

function formatDuration(value) {
  return Number.isFinite(value) ? `${value} ms` : "未知";
}

function formatFailures(failures = []) {
  if (failures.length === 0) return "無";

  return failures
    .slice(0, 5)
    .map((failure) => {
      const type = failure.type || "unknown";
      const target = failure.url || failure.channelId || "未知目標";
      const error = failure.error ? `：${failure.error}` : "";
      return `[${type}] ${target}${error}`;
    })
    .join("\n");
}

export function formatCrawlStatus({
  discordReady = false,
  mongoState = {},
  state = {},
} = {}) {
  const latest = state.latestRun;
  const lock = state.lock || {};
  const health = state.health || {};
  const counts = latest?.counts || {};
  const status = latest?.status;
  const failedChannels = latest?.failedChannels || [];

  const lines = [
    "📊 爬蟲狀態",
    `Discord Client：${discordReady ? "Ready" : "未 Ready"}`,
    `MongoDB：${MONGO_LABELS[mongoState.label] || mongoState.label || "未知"}`,
    `目前執行中：${lock.active ? `是（runId: ${lock.runId || "未知"}）` : "否"}`,
    `最近結果：${status ? STATUS_LABELS[status] || status : "無歷史紀錄"}`,
  ];

  if (latest) {
    lines.push(
      `來源：${latest.source || "未知"}`,
      `開始：${formatDate(latest.startedAt)}`,
      `結束：${formatDate(latest.finishedAt)}`,
      `耗時：${formatDuration(latest.durationMs)}`,
      `抓取：影片 ${counts.videos || 0}、直播 ${counts.streams || 0}`,
      `發送：${counts.sent || 0}`,
      `失敗頻道：${formatFailures(failedChannels)}`,
    );
  } else {
    lines.push(
      "開始：未知",
      "結束：未知",
      "耗時：未知",
      "抓取：影片 0、直播 0",
      "發送：0",
      "失敗頻道：無",
    );
  }

  lines.push(
    `連續失敗次數：${health.consecutiveFailures || 0}`,
    `下一次排程：${formatDate(state.nextCrawlAt)}`,
  );

  return lines.join("\n").slice(0, 1900);
}
