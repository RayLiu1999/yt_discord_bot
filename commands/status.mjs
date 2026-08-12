import { MessageFlags, SlashCommandBuilder } from "discord.js";

import { getCurrentCrawlState } from "#src/functions";
import { getMongoConnectionState } from "#src/db";
import { formatCrawlStatus } from "#src/status";

export const data = new SlashCommandBuilder()
  .setName("status")
  .setDescription("查看 Bot、資料庫與爬蟲執行狀態");

export async function execute(interaction) {
  try {
    const state = await getCurrentCrawlState();
    await interaction.reply({
      content: formatCrawlStatus({
        discordReady: interaction.client.isReady(),
        mongoState: getMongoConnectionState(),
        state,
      }),
      flags: MessageFlags.Ephemeral,
    });
  } catch (error) {
    await interaction.reply({
      content: `無法讀取爬蟲狀態（${error.message || "未知錯誤"}）`,
      flags: MessageFlags.Ephemeral,
    });
  }
}
