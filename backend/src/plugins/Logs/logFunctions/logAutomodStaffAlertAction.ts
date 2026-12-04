import { GuildBasedChannel, User } from "discord.js";
import { GuildPluginData } from "vety";
import { deactivateMentions, disableCodeBlocks } from "vety/helpers";
import { LogType } from "../../../data/LogType.js";
import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { createTypedTemplateSafeValueContainer } from "../../../templateFormatter.js";
import { resolveUser } from "../../../utils.js";
import { isGuildChannel } from "../../../utils/isGuildChannel.js";
import { resolveChannelIds } from "../../../utils/resolveChannelIds.js";
import {
  channelToTemplateSafeChannel,
  savedMessageToTemplateSafeSavedMessage,
  TemplateSafeChannel,
  userToTemplateSafeUser,
} from "../../../utils/templateSafeObjects.js";
import { LogsPluginType } from "../types.js";
import { log } from "../util/log.js";

export interface LogAutomodStaffAlertActionData {
  modId: string;
  savedMessage: SavedMessage;
  reason: string;
  actionSummary: string;
  ruleName: string;
}

export function logAutomodStaffAlertAction(
  pluginData: GuildPluginData<LogsPluginType>,
  data: LogAutomodStaffAlertActionData,
): Promise<void> {
  return (async () => {
    const [modUser, targetUser, channelRaw] = await Promise.all([
      resolveUser(pluginData.client, data.modId, "Logs:logAutomodStaffAlertAction:mod"),
      resolveUser(pluginData.client, data.savedMessage.user_id, "Logs:logAutomodStaffAlertAction:user"),
      pluginData.guild.channels.fetch(data.savedMessage.channel_id).catch(() => null),
    ]);

    const safeChannel =
      channelRaw && isGuildChannel(channelRaw)
        ? channelToTemplateSafeChannel(channelRaw as GuildBasedChannel)
        : new TemplateSafeChannel({
            id: data.savedMessage.channel_id,
            name: "Unknown channel",
            mention: `<#${data.savedMessage.channel_id}>`,
          });

    const exclusion =
      channelRaw && isGuildChannel(channelRaw)
        ? resolveChannelIds(channelRaw)
        : { channel: data.savedMessage.channel_id, category: null, thread: null };

    await log(
      pluginData,
      LogType.AUTOMOD_STAFF_ALERT_ACTION,
      createTypedTemplateSafeValueContainer({
        mod: userToTemplateSafeUser(modUser),
        user: userToTemplateSafeUser(targetUser),
        channel: safeChannel,
        reason: data.reason,
        message: savedMessageToTemplateSafeSavedMessage(data.savedMessage),
        actionSummary: data.actionSummary,
        messageText: disableCodeBlocks(deactivateMentions(data.savedMessage.data.content ?? "")),
        ruleName: data.ruleName,
      }),
      {
        userId: data.savedMessage.user_id,
        bot: targetUser instanceof User ? targetUser.bot : false,
        ...exclusion,
        messageTextContent: data.savedMessage.data.content ?? undefined,
      },
    );
  })();
}
