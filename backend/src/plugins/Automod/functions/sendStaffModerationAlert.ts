import { EmbedBuilder, Invite, Snowflake } from "discord.js";
import { GuildPluginData } from "vety";
import { logger } from "../../../logger.js";
import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { createDisabledButtonRow, isGuildInvite, noop, renderUsername, resolveUser } from "../../../utils.js";
import { AutomodPluginType } from "../types.js";
import { buildStaffAlertButtonRow } from "./staffAlertComponents.js";

/** Discord embed limits */
const EMBED_FIELD_VALUE_MAX = 1024;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function pruneExpiredCooldowns(cooldowns: Map<string, number>, now: number): void {
  for (const [key, expiry] of cooldowns) {
    if (expiry <= now) cooldowns.delete(key);
  }
}

export async function sendStaffModerationAlert(
  pluginData: GuildPluginData<AutomodPluginType>,
  savedMessage: SavedMessage,
  reason: string,
  options: {
    channelId: Snowflake;
    ping?: string | null;
    cooldownSeconds: number;
    ruleName: string;
    matchedInvite?: Invite | null;
  },
): Promise<boolean> {
  const { channelId, ping, cooldownSeconds, ruleName, matchedInvite } = options;

  const contentKey = `${savedMessage.user_id}:${(savedMessage.data.content ?? "").slice(0, 500)}`;
  const now = Date.now();
  const cooldowns = pluginData.state.staffAlertCooldowns;
  const cooldownExpiry = cooldowns.get(contentKey);
  if (cooldownExpiry && cooldownExpiry > now) return false;
  if (cooldownSeconds > 0) {
    pruneExpiredCooldowns(cooldowns, now);
    cooldowns.set(contentKey, now + cooldownSeconds * 1000);
  }

  const alertChannel = pluginData.guild.channels.cache.get(channelId as Snowflake);
  if (!alertChannel?.isTextBased()) return false;

  const user = await resolveUser(pluginData.client, savedMessage.user_id, "Automod:sendStaffModerationAlert");
  const username = renderUsername(user);

  const embed = new EmbedBuilder()
    .setTitle("Automod alert")
    .setColor(0xe74c3c)
    .setTimestamp()
    .addFields(
      {
        name: "User",
        value: clip(`<@${savedMessage.user_id}> (${username}, \`${savedMessage.user_id}\`)`, EMBED_FIELD_VALUE_MAX),
        inline: false,
      },
      { name: "Reason", value: clip(reason || "Automod match", 1000), inline: false },
    );

  if (ruleName) {
    embed.addFields({ name: "Rule", value: clip(ruleName, EMBED_FIELD_VALUE_MAX), inline: false });
  }

  if (matchedInvite && isGuildInvite(matchedInvite)) {
    const inviteGuild = matchedInvite.guild!;
    const creator = matchedInvite.inviter;
    const lines: string[] = [
      `**Server:** ${inviteGuild.name} (\`${inviteGuild.id}\`)`,
      `**Members:** ${matchedInvite.memberCount ?? "Unknown"}`,
      ...(creator ? [`**Created by:** ${renderUsername(creator)} (\`${creator.id}\`)`] : []),
      `**Code:** \`${matchedInvite.code}\``,
    ];
    embed.addFields({ name: "Invite info", value: clip(lines.join("\n"), EMBED_FIELD_VALUE_MAX), inline: false });
  }

  const logRuleName = ruleName || "—";

  // Persist the alert first: the buttons' custom ids carry its row id. Button clicks are handled by
  // StaffAlertInteractionEvt, so they keep working after a restart until the alert expires (7 days).
  let alertId: number | null = null;
  try {
    alertId = await pluginData.state.staffAlerts.create({
      channelId: alertChannel.id,
      targetUserId: savedMessage.user_id,
      ruleName: logRuleName,
      reason,
      savedMessage: {
        id: savedMessage.id,
        guild_id: savedMessage.guild_id,
        channel_id: savedMessage.channel_id,
        user_id: savedMessage.user_id,
        is_bot: savedMessage.is_bot,
        data: savedMessage.data,
        posted_at: savedMessage.posted_at,
      },
    });
  } catch (err) {
    // Still post the alert, just without buttons
    logger.warn(`Automod staff alert: failed to save alert for ${savedMessage.user_id}: ${err}`);
  }

  const row = alertId != null ? buildStaffAlertButtonRow(alertId) : null;

  const alertMessage = await alertChannel
    .send({
      content: ping ?? undefined,
      embeds: [embed.toJSON()],
      components: row ? [row] : [],
      ...(ping ? { allowedMentions: { parse: ["everyone", "users", "roles"] as const } } : {}),
    })
    .catch((err) => {
      logger.warn(`Automod staff alert: failed to post alert in ${channelId}: ${err}`);
      return null;
    });

  if (!alertMessage) {
    if (alertId != null) {
      await pluginData.state.staffAlerts.delete(alertId).catch(noop);
    }
    return false;
  }

  if (alertId != null && row) {
    try {
      await pluginData.state.staffAlerts.setMessageId(alertId, alertMessage.id);
    } catch (err) {
      // Without a message id, clicks answer "still being posted" for about a minute and then treat the alert as
      // expired (see loadActiveAlert); disable the buttons now so they don't look live in the meantime
      logger.warn(`Automod staff alert: failed to save message id for alert ${alertId}: ${err}`);
      await alertMessage.edit({ components: [createDisabledButtonRow(row)] }).catch(noop);
    }
  }

  return true;
}
