import test from "node:test";
import assert from "node:assert/strict";

import {
  calculateRetryDelay,
  fetchWithRetry,
  isRetryableStatus,
  parseRetryAfter,
} from "#src/http-retry";

function response(status) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
  };
}

test("retryable status 包含 408、429 與 5xx，但不包含 404", () => {
  assert.equal(isRetryableStatus(408), true);
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(404), false);
});

test("Retry-After 優先於 exponential backoff", () => {
  assert.equal(parseRetryAfter("2"), 2000);
  assert.equal(calculateRetryDelay({ attempt: 2, retryAfter: "2" }), 2000);
  assert.equal(calculateRetryDelay({ attempt: 2 }), 2000);
});

test("500 會重試，成功後回傳成功 response", async () => {
  let attempts = 0;
  const sleeps = [];
  const result = await fetchWithRetry("https://example.test", {
    fetchImpl: async () => {
      attempts += 1;
      return response(attempts === 1 ? 500 : 200);
    },
    maxRetries: 3,
    sleepImpl: async (time) => sleeps.push(time),
  });

  assert.equal(result.status, 200);
  assert.equal(attempts, 2);
  assert.deepEqual(sleeps, [500]);
});

test("timeout / network error 可重試，超過次數後拋出 timeout", async () => {
  let attempts = 0;
  await assert.rejects(
    fetchWithRetry("https://example.test", {
      fetchImpl: async () => {
        attempts += 1;
        const error = new Error("request aborted");
        error.name = "AbortError";
        throw error;
      },
      maxRetries: 1,
      sleepImpl: async () => {},
    }),
    (error) => error.code === "ETIMEDOUT",
  );
  assert.equal(attempts, 2);
});
