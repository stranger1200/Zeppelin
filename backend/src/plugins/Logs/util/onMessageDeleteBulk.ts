import { Snowflake } from "discord.js";
import { GuildPluginData } from "vety";
import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { getBaseUrl } from "../../../pluginUtils.js";
import { logMessageDeleteBulk } from "../logFunctions/logMessageDeleteBulk.js";
import { LogsPluginType } from "../types.js";
import { MESSAGE_DELETE_LOG_TYPES } from "./getMessageDeleteLogType.js";
import { isLogIgnored } from "./isLogIgnored.js";

export async function onMessageDeleteBulk(pluginData: GuildPluginData<LogsPluginType>, savedMessages: SavedMessage[]) {
  // Message delete logs may be ignored under any of the message delete log types (e.g. MESSAGE_DELETE_POLL)
  if (MESSAGE_DELETE_LOG_TYPES.some((type) => isLogIgnored(pluginData, type, savedMessages[0].id))) {
    return;
  }

  const channel = pluginData.guild.channels.cache.get(savedMessages[0].channel_id as Snowflake);
  if (!channel?.isTextBased()) {
    return;
  }

  const archiveId = await pluginData.state.archives.createFromSavedMessages(savedMessages, pluginData.guild);
  const archiveUrl = pluginData.state.archives.getUrl(getBaseUrl(pluginData), archiveId);
  const authorIds = Array.from(new Set(savedMessages.map((item) => `\`${item.user_id}\``)));

  logMessageDeleteBulk(pluginData, {
    count: savedMessages.length,
    authorIds,
    channel,
    archiveUrl,
  });
}
