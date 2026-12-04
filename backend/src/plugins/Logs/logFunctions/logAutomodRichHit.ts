import { GuildTextBasedChannel, User } from "discord.js";
import { GuildPluginData } from "vety";
import { deactivateMentions } from "vety/helpers";
import { LogType } from "../../../data/LogType.js";
import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { createTypedTemplateSafeValueContainer } from "../../../templateFormatter.js";
import { breakDiscordInviteHostsInLogText, UnknownUser } from "../../../utils.js";
import { resolveChannelIds } from "../../../utils/resolveChannelIds.js";
import {
  channelToTemplateSafeChannel,
  savedMessageToTemplateSafeSavedMessage,
  userToTemplateSafeUser,
} from "../../../utils/templateSafeObjects.js";
import { LogsPluginType } from "../types.js";
import { getPollLogFieldsFromSavedMessage } from "../util/formatPollLogFields.js";
import { automodForwardSourceTemplateFields } from "../util/getMessageReplyLogInfo.js";
import { log } from "../util/log.js";

export type AutomodRichHitSource = "forward" | "poll";

export interface LogAutomodRichHitData {
  rule: string;
  prettyName: string | undefined;
  user: User | UnknownUser;
  users: Array<User | UnknownUser>;
  channel: GuildTextBasedChannel;
  matchSummary: string;
  actionsTaken: string;
  /** Combined summary + actions; kept for custom formats that used legacy `{reason}`. */
  reason: string;
  message: SavedMessage;
  messageText: string;
  source: AutomodRichHitSource;
}

function automodRichHitBase(data: LogAutomodRichHitData) {
  return {
    rule: data.rule,
    prettyName: data.prettyName,
    user: userToTemplateSafeUser(data.user),
    users: data.users.map((u) => userToTemplateSafeUser(u)),
    channel: channelToTemplateSafeChannel(data.channel),
    matchSummary: breakDiscordInviteHostsInLogText(data.matchSummary ?? ""),
    actionsTaken: data.actionsTaken,
    reason: breakDiscordInviteHostsInLogText(data.reason ?? ""),
    message: savedMessageToTemplateSafeSavedMessage(data.message),
    messageText: deactivateMentions(breakDiscordInviteHostsInLogText(data.messageText)),
  };
}

export function logAutomodRichHit(pluginData: GuildPluginData<LogsPluginType>, data: LogAutomodRichHitData) {
  const exclusion = {
    userId: data.user.id,
    bot: data.user instanceof User ? data.user.bot : false,
    ...resolveChannelIds(data.channel),
  };

  if (data.source === "forward") {
    const forwardFields = automodForwardSourceTemplateFields(data.message);
    return log(
      pluginData,
      LogType.AUTOMOD_FORWARD,
      createTypedTemplateSafeValueContainer({
        ...automodRichHitBase(data),
        forwardLink: forwardFields.forwardLink,
        forwardTimestamp: forwardFields.forwardTimestamp,
        forwardSummary: forwardFields.forwardSummary,
      }),
      exclusion,
    );
  }

  const { pollQuestion, pollAnswers } = getPollLogFieldsFromSavedMessage(data.message, pluginData.config.get());
  return log(
    pluginData,
    LogType.AUTOMOD_POLL,
    createTypedTemplateSafeValueContainer({
      ...automodRichHitBase(data),
      pollQuestion,
      pollAnswers,
    }),
    exclusion,
  );
}
