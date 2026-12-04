import { GuildPluginData } from "vety";
import { ISavedMessageAttachmentData, SavedMessage } from "../../../data/entities/SavedMessage.js";
import {
  breakDiscordInviteHostsInLogText,
  messageLink,
  messageSummary,
  summariseMessageLikeData,
  useMediaUrls,
} from "../../../utils.js";
import { TemplateSafeValueContainer } from "../../../templateFormatter.js";
import {
  savedMessageToTemplateSafeSavedMessage,
  TemplateSafeSavedMessage,
} from "../../../utils/templateSafeObjects.js";
import { LogsPluginType } from "../types.js";

export interface MessageReplyLogInfo {
  /** Raw URL to the original message (no formatting) */
  originalMessageLink: string;
  /** Forward/reply metadata for custom formatting */
  forwardLink: string;
  forwardTimestamp: string;
  forwardSummary: string;
  /** Pre-formatted reply info for normal replies (empty for forwards) */
  replyInfo: string;
  reply: TemplateSafeValueContainer | null;
}

/** Reference type: 0 = reply, 1 = forward */
const MESSAGE_REFERENCE_TYPE_FORWARD = 1;

/** Sync fields for forward source (Discord message URL + snapshot time/summary). Empty strings if not a forward or reference incomplete. */
export function automodForwardSourceTemplateFields(message: SavedMessage): {
  forwardLink: string;
  forwardTimestamp: string;
  forwardSummary: string;
} {
  const reference = message.data.reference;
  if (!reference?.messageId || !reference.channelId || reference.type !== MESSAGE_REFERENCE_TYPE_FORWARD) {
    return { forwardLink: "", forwardTimestamp: "", forwardSummary: "" };
  }
  const link = messageLink(reference.guildId ?? message.guild_id, reference.channelId, reference.messageId);
  const snapshot = message.data.message_snapshots?.[0]?.message;
  let timestamp = "";
  let summary = "";
  if (snapshot) {
    if (snapshot.timestamp) {
      timestamp = `<t:${Math.floor(snapshot.timestamp / 1000)}>`;
    }
    summary = summariseMessageLikeData(snapshot);
  }
  return {
    forwardLink: link,
    forwardTimestamp: timestamp,
    forwardSummary: summary,
  };
}

export async function getMessageReplyLogInfo(
  pluginData: GuildPluginData<LogsPluginType>,
  message: SavedMessage,
): Promise<MessageReplyLogInfo> {
  const reference = message.data.reference;
  if (!reference?.messageId || !reference.channelId) {
    return {
      originalMessageLink: "",
      forwardLink: "",
      forwardTimestamp: "",
      forwardSummary: "",
      replyInfo: "",
      reply: null,
    };
  }

  const isForward = reference.type === MESSAGE_REFERENCE_TYPE_FORWARD;
  const link = messageLink(reference.guildId ?? message.guild_id, reference.channelId, reference.messageId);
  const safeLink = breakDiscordInviteHostsInLogText(link);
  let timestamp: string | null = null;
  let summary = "";
  let timestampMs: number | null = null;
  let templateSafeMessage: TemplateSafeSavedMessage | null = null;
  let replyInfo = "";

  // For forwards, use the saved snapshot; don’t fetch the referenced message (may be another guild).
  if (isForward && message.data.message_snapshots?.length) {
    const fwd = automodForwardSourceTemplateFields(message);
    if (fwd.forwardTimestamp) {
      const snapshot = message.data.message_snapshots?.[0]?.message;
      if (snapshot?.timestamp) timestampMs = snapshot.timestamp;
    }
    timestamp = fwd.forwardTimestamp || null;
    summary = fwd.forwardSummary;
  } else {
    const referencedMessage = await pluginData.state.savedMessages.find(reference.messageId, true);
    if (referencedMessage) {
      if (referencedMessage.data.attachments) {
        for (const attachment of referencedMessage.data.attachments as ISavedMessageAttachmentData[]) {
          attachment.url = useMediaUrls(attachment.url);
        }
      }

      timestampMs = referencedMessage.data.timestamp;
      timestamp = `<t:${Math.floor(timestampMs / 1000)}>`;
      summary = messageSummary(referencedMessage);
      templateSafeMessage = savedMessageToTemplateSafeSavedMessage(referencedMessage);
    }

    if (!isForward) {
      replyInfo = `\n**Replied To:** [Jump to message](${link})`;
      if (timestamp) replyInfo += ` (posted at ${timestamp})`;
      if (summary) replyInfo += `\n${summary}`;
    }
  }

  const reply = new TemplateSafeValueContainer({
    link: safeLink,
    timestamp,
    timestampMs,
    summary,
    message: templateSafeMessage,
  });

  return {
    originalMessageLink: safeLink,
    forwardLink: isForward ? link : "",
    forwardTimestamp: isForward ? (timestamp ?? "") : "",
    forwardSummary: isForward ? summary : "",
    replyInfo,
    reply,
  };
}
