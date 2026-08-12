/**
 * 將逗號分隔的環境變數轉成乾淨的關鍵字陣列。
 */
export function parseKeywordList(value) {
  if (Array.isArray(value)) {
    return value
      .flatMap((item) => String(item ?? "").split(","))
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 只根據標題判斷 include / exclude 規則，方便獨立測試。
 */
export function matchesKeywordFilter(title, filter = {}) {
  const normalizedTitle = String(title ?? "").toLocaleLowerCase();
  const include = parseKeywordList(filter.include).map((item) =>
    item.toLocaleLowerCase(),
  );
  const exclude = parseKeywordList(filter.exclude).map((item) =>
    item.toLocaleLowerCase(),
  );

  if (exclude.some((keyword) => normalizedTitle.includes(keyword))) {
    return false;
  }

  return (
    include.length === 0 ||
    include.some((keyword) => normalizedTitle.includes(keyword))
  );
}

/**
 * 建立原本的純文字批次訊息：每個 YouTube 連結一行。
 */
export function buildPlainTextBatch(items = []) {
  return items
    .map((item) => item?.link)
    .filter(Boolean)
    .join("\n");
}
