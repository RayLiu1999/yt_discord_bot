const VIDEO_COLOR = 0x3498db;
const STREAM_COLOR = 0xe74c3c;
const MAX_TITLE_LENGTH = 256;
const MAX_FIELD_VALUE_LENGTH = 1024;

function truncate(value, maxLength) {
  const text = String(value ?? "");
  return text.length > maxLength
    ? `${text.slice(0, maxLength - 1)}…`
    : text;
}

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

function parseTimestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value * 1000);
  }

  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    return new Date(Number(value) * 1000);
  }

  return null;
}

function isUsableUrl(value) {
  if (!value) return false;

  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 建立 Discord Embed payload。此函式不碰 Discord client，也不產生 mention。
 */
export function buildVideoEmbed(item = {}, type = "videos") {
  const isStream = type === "streams";
  const title = truncate(item.title || "未命名內容", MAX_TITLE_LENGTH);
  const link = isUsableUrl(item.link) ? item.link : undefined;
  const embed = {
    title: isStream ? `🔴 LIVE｜${title}` : title,
    color: isStream ? STREAM_COLOR : VIDEO_COLOR,
    fields: [],
  };

  if (link) embed.url = link;

  if (isUsableUrl(item.pic || item.thumbnail)) {
    embed.thumbnail = { url: item.pic || item.thumbnail };
  }

  const timestamp = parseTimestamp(item.time || item.publishedTime);
  if (timestamp && !Number.isNaN(timestamp.getTime())) {
    embed.timestamp = timestamp.toISOString();
  } else if (item.time || item.publishedTime) {
    embed.fields.push({
      name: "發布時間",
      value: truncate(item.time || item.publishedTime, MAX_FIELD_VALUE_LENGTH),
      inline: true,
    });
  }

  if (item.duration && item.duration !== "無") {
    embed.fields.push({
      name: "影片長度",
      value: truncate(item.duration, MAX_FIELD_VALUE_LENGTH),
      inline: true,
    });
  }

  if (item.views || item.viewCount) {
    embed.fields.push({
      name: "觀看數",
      value: truncate(item.views || item.viewCount, MAX_FIELD_VALUE_LENGTH),
      inline: true,
    });
  }

  if (embed.fields.length === 0) delete embed.fields;

  return embed;
}

export function buildVideoEmbedBatch(items = [], type = "videos") {
  return items
    .filter(Boolean)
    .map((item) => buildVideoEmbed(item, type));
}

export const notificationColors = Object.freeze({
  videos: VIDEO_COLOR,
  streams: STREAM_COLOR,
});
