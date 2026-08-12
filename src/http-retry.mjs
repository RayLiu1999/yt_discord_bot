import fetch from "node-fetch";

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_RETRY_BASE_DELAY_MS = 500;

export function isRetryableStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function isRetryableError(error) {
  if (!error) return true;

  return (
    error.name === "AbortError" ||
    error.code === "ETIMEDOUT" ||
    error.code === "ECONNRESET" ||
    error.code === "ECONNREFUSED" ||
    error.code === "EAI_AGAIN" ||
    /timed? ?out|network|socket|fetch failed/i.test(error.message || "")
  );
}

/**
 * 解析 Retry-After 的秒數或 HTTP date；無效值回傳 null。
 */
export function parseRetryAfter(value, now = Date.now()) {
  if (value === null || value === undefined || value === "") return null;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return null;

  return Math.max(0, timestamp - now);
}

export function calculateRetryDelay({
  attempt,
  retryAfter,
  baseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
}) {
  const retryAfterMs = parseRetryAfter(retryAfter);
  if (retryAfterMs !== null) return retryAfterMs;

  return baseDelayMs * 2 ** Math.max(0, attempt);
}

export function shouldRetry({ attempt, maxRetries, status, error }) {
  if (attempt >= maxRetries) return false;
  if (status !== undefined && status !== null) return isRetryableStatus(status);
  return isRetryableError(error);
}

function sleep(time) {
  return new Promise((resolve) => setTimeout(resolve, time));
}

/**
 * 封裝 timeout 與 retry。attempt 從 0 開始，maxRetries 代表額外重試次數。
 */
export async function fetchWithRetry(
  url,
  {
    fetchImpl = fetch,
    fetchOptions = {},
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    baseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    sleepImpl = sleep,
  } = {},
) {
  for (let attempt = 0; ; attempt += 1) {
    const controller = new AbortController();
    let timer;

    try {
      timer = setTimeout(() => controller.abort(), timeoutMs);
      const response = await fetchImpl(url, {
        ...fetchOptions,
        signal: controller.signal,
      });

      if (
        shouldRetry({
          attempt,
          maxRetries,
          status: response.status,
        })
      ) {
        const retryAfter = response.headers?.get?.("retry-after");
        await sleepImpl(
          calculateRetryDelay({ attempt, retryAfter, baseDelayMs }),
        );
        continue;
      }

      return response;
    } catch (error) {
      const normalizedError =
        error?.name === "AbortError"
          ? Object.assign(new Error(`請求逾時（${timeoutMs}ms）`), {
              code: "ETIMEDOUT",
              cause: error,
            })
          : error;

      if (
        !shouldRetry({
          attempt,
          maxRetries,
          error: normalizedError,
        })
      ) {
        throw normalizedError;
      }

      await sleepImpl(
        calculateRetryDelay({ attempt, baseDelayMs }),
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
