import { randomUUID } from "node:crypto";

import crawler from "#src/crawler";
import {
  acquireCrawlLock,
  releaseCrawlLock,
  createCrawlRun,
  finishCrawlRun,
  setAppState,
  getAppState,
  sendMessage,
  addErrorLog,
} from "#src/functions";
import config from "#src/config";

const DEFAULT_LEASE_MS = 10 * 60 * 1000;
const DEGRADED_STATUSES = new Set(["partial", "failed"]);

function emptyCounts() {
  return { videos: 0, streams: 0, sent: 0 };
}

function safeErrorMessage(error) {
  return error?.message || String(error || "未知錯誤");
}

export function determineCrawlStatus({
  attemptedChannels = 0,
  failedChannels = [],
}) {
  if (failedChannels.length === 0) return "success";
  if (attemptedChannels > failedChannels.length) return "partial";
  return "failed";
}

export function createRunResult({
  runId,
  source,
  startedAt,
  finishedAt,
  status,
  counts = emptyCounts(),
  failedChannels = [],
  errorSummary = [],
}) {
  return {
    status,
    source,
    runId,
    startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    counts: {
      videos: counts.videos || 0,
      streams: counts.streams || 0,
      sent: counts.sent || 0,
    },
    failedChannels,
    errorSummary,
  };
}

export function getHealthTransition(previous, status) {
  const previousHealth = previous?.health || "healthy";
  const nextHealth = DEGRADED_STATUSES.has(status) ? "degraded" : "healthy";
  const changed = previousHealth !== nextHealth;
  const consecutiveFailures =
    nextHealth === "degraded"
      ? (previous?.consecutiveFailures || 0) + 1
      : 0;

  return {
    from: previousHealth,
    to: nextHealth,
    changed,
    shouldAlert: changed,
    recovered: previousHealth === "degraded" && nextHealth === "healthy",
    state: {
      health: nextHealth,
      consecutiveFailures,
      lastStatus: status,
      updatedAt: new Date().toISOString(),
    },
  };
}

function parseHealth(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function formatAlert(result, transition) {
  if (transition.recovered) {
    return `✅ 爬蟲已恢復正常（${result.source}，run ${result.runId}）`;
  }

  const failures = result.failedChannels
    .slice(0, 5)
    .map((item) => {
      const type = item.type || "unknown";
      const url = item.url ? ` ${item.url}` : "";
      const error = item.error ? `：${item.error}` : "";
      return `- [${type}]${url}${error}`;
    })
    .join("\n");

  return [
    `⚠️ 爬蟲狀態降級（${result.status}，run ${result.runId}）`,
    failures || "- 未知錯誤",
  ].join("\n");
}

async function updateHealth(client, result, dependencies) {
  const previous = parseHealth(await dependencies.getAppState("crawlHealth"));
  const transition = getHealthTransition(previous, result.status);
  await dependencies.setAppState(
    "crawlHealth",
    JSON.stringify(transition.state),
  );

  if (transition.shouldAlert && client) {
    const sent = await dependencies.sendMessage(
      client,
      config.VIDEO_CHANNEL_ID,
      formatAlert(result, transition),
    );
    if (!sent) {
      dependencies.addErrorLog("爬蟲狀態告警發送失敗");
    }
  }
}

const defaultDependencies = {
  acquireCrawlLock,
  releaseCrawlLock,
  createCrawlRun,
  finishCrawlRun,
  setAppState,
  getAppState,
  sendMessage,
  addErrorLog,
  crawl: crawler,
};

/**
 * 排程與 /crawl 共用的唯一入口。dependencies 只供測試注入，不改變正式流程。
 */
export async function runCrawl(
  client,
  { source = "manual", leaseMs = DEFAULT_LEASE_MS, dependencies = {} } = {},
) {
  const deps = { ...defaultDependencies, ...dependencies };
  const runId = randomUUID();
  const startedAt = new Date();
  const lock = await deps.acquireCrawlLock(runId, leaseMs, startedAt);

  if (!lock) {
    const finishedAt = new Date();
    return createRunResult({
      runId,
      source,
      startedAt,
      finishedAt,
      status: "skipped",
    });
  }

  let runCreated = false;
  let result;

  try {
    await deps.setAppState("lastCrawlTime", String(startedAt.getTime()));
    await deps.createCrawlRun({
      runId,
      source,
      status: "running",
      startedAt,
      counts: emptyCounts(),
    });
    runCreated = true;

    try {
      const crawlResult = (await deps.crawl(client)) || {};
      const finishedAt = new Date();
      const failedChannels = crawlResult.failedChannels || [];
      result = createRunResult({
        runId,
        source,
        startedAt,
        finishedAt,
        status: determineCrawlStatus({
          attemptedChannels: crawlResult.attemptedChannels || 0,
          failedChannels,
        }),
        counts: crawlResult.counts,
        failedChannels,
        errorSummary: crawlResult.errorSummary || [],
      });
    } catch (error) {
      const finishedAt = new Date();
      result = createRunResult({
        runId,
        source,
        startedAt,
        finishedAt,
        status: "failed",
        errorSummary: [safeErrorMessage(error)],
      });
      deps.addErrorLog("爬蟲執行失敗", error);
    }

    if (runCreated) {
      try {
        await deps.finishCrawlRun(result.runId, result);
      } catch (error) {
        deps.addErrorLog("保存爬蟲執行紀錄失敗", error);
      }
    }

    try {
      await updateHealth(client, result, deps);
    } catch (error) {
      deps.addErrorLog("更新爬蟲健康狀態失敗", error);
    }

    return result;
  } finally {
    try {
      await deps.releaseCrawlLock(runId);
    } catch (error) {
      deps.addErrorLog("釋放爬蟲執行鎖失敗", error);
    }
  }
}
