import { SlashCommandBuilder } from "discord.js";
import { runCrawl } from "#src/crawl-runner";
import { addErrorLog } from "#src/functions";

export const data = new SlashCommandBuilder()
  .setName("crawl")
  .setDescription("手動觸發 YouTube 影片 / 直播爬蟲");

export async function execute(interaction) {
  // 先回應使用者，避免 3 秒 interaction 逾時
  await interaction.reply("開始抓取影片與直播...");

  try {
    const result = await runCrawl(interaction.client, { source: "manual" });
    const message = {
      success: "爬蟲執行完畢",
      partial: "爬蟲部分完成，請使用 /status 查看失敗頻道",
      failed: "爬蟲執行失敗，請使用 /status 查看錯誤",
      skipped: "目前已有爬蟲執行中，本次未重複執行",
    }[result.status] || "爬蟲執行完畢";
    await interaction.followUp(
      `${message}（影片 ${result.counts.videos}、直播 ${result.counts.streams}、發送 ${result.counts.sent}）`,
    );
  } catch (error) {
    addErrorLog(error);
    await interaction.followUp("爬蟲執行失敗！");
  }
}
