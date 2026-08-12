import dotenv from "dotenv";
import { parseKeywordList } from "#src/notifications";

dotenv.config();

const DEFAULT_LIVE_NOTIFICATION_CHANNEL_ID = "1537053651862822952";

export default {
  TOKEN: process.env.TOKEN,
  CRAWLER_TYPE: process.env.CRAWLER_TYPE,
  VIDEO_CHANNEL_ID: process.env.VIDEO_CHANNEL_ID,
  STREAM_CHANNEL_ID: process.env.STREAM_CHANNEL_ID,
  // 直播內容仍發送到 STREAM_CHANNEL_ID；直播開始 Tag 通知使用獨立頻道。
  LIVE_NOTIFICATION_CHANNEL_ID:
    process.env.LIVE_NOTIFICATION_CHANNEL_ID ||
    DEFAULT_LIVE_NOTIFICATION_CHANNEL_ID,
  MONGODB_URI: process.env.MONGODB_URI,
  VIDEO_INCLUDE_KEYWORDS: parseKeywordList(process.env.VIDEO_INCLUDE_KEYWORDS),
  VIDEO_EXCLUDE_KEYWORDS: parseKeywordList(process.env.VIDEO_EXCLUDE_KEYWORDS),
  STREAM_INCLUDE_KEYWORDS: parseKeywordList(process.env.STREAM_INCLUDE_KEYWORDS),
  STREAM_EXCLUDE_KEYWORDS: parseKeywordList(process.env.STREAM_EXCLUDE_KEYWORDS),
};
