import { z } from "zod";
import {
  breakDiscordInviteHostsInLogText,
  GuildInvite,
  isGuildInvite,
  resolveInvite,
  zSnowflake,
} from "../../../utils.js";
import { sendStaffModerationAlert } from "../functions/sendStaffModerationAlert.js";
import { automodAction, type AutomodTriggerMatchResult } from "../helpers.js";

const configSchema = z.strictObject({
  channel: zSnowflake,
  /** If empty, alert on every match; if set, only when a resolved guild invite’s server name contains any keyword (case-insensitive). Other actions unchanged. */
  invite_guild_name_alert_keywords: z.array(z.string().min(1).max(100)).max(50).default([]),
  /** When keywords are set: optional Automod log label when no staff ping was sent (else defaults to pretty_name or rule key). */
  automod_log_label_without_staff_ping: z.string().min(1).max(80).optional(),
  /** @deprecated Ignored; log label when staff alert is sent matches the rule display name. */
  automod_log_label_with_staff_ping: z.string().min(1).max(80).optional(),
  ping: z.string().max(100).nullable().default(null),
  cooldown_seconds: z.number().int().min(0).default(30),
});

export const StaffAlertAction = automodAction({
  configSchema,

  async apply({ pluginData, contexts, actionConfig, matchResult, ruleName, prettyName }) {
    const msg = contexts[0]?.message;
    const keywords = actionConfig.invite_guild_name_alert_keywords;
    const useInviteStaffLogLabels = keywords.length > 0;
    const ruleDisplayName = prettyName?.trim() || "" || ruleName || "automod";
    const labelWithoutPing = actionConfig.automod_log_label_without_staff_ping ?? ruleDisplayName;
    const hasCustomLogLabel = actionConfig.automod_log_label_without_staff_ping != null;

    const setAutomodLogRuleLabel = (label: string) => {
      if (!useInviteStaffLogLabels) return;
      // Default log label is pretty_name / rule key unless a custom no-ping label is set.
      if (!hasCustomLogLabel && label === ruleDisplayName) return;
      matchResult.automodLogRuleLabel = label;
    };

    if (!msg) {
      setAutomodLogRuleLabel(labelWithoutPing);
      return;
    }

    const reasonRaw =
      (typeof matchResult.summary === "string" && matchResult.summary) ||
      (typeof matchResult.fullSummary === "string" && matchResult.fullSummary) ||
      "Automod match";
    const reason = breakDiscordInviteHostsInLogText(reasonRaw);

    const extra = (matchResult as AutomodTriggerMatchResult<{ invite?: GuildInvite; code?: unknown }>).extra;
    let matchedInvite: GuildInvite | null = extra?.invite ?? null;

    if (keywords.length > 0) {
      // match_invites only resolves the invite for guild filters; for invite-code filter matches, resolve it here
      // (cached) so the guild name can be checked. Only done when keywords are configured, to keep other rules fast.
      if (!matchedInvite && typeof extra?.code === "string") {
        const resolved = await resolveInvite(pluginData.client, extra.code);
        if (resolved && isGuildInvite(resolved)) matchedInvite = resolved;
      }

      if (!matchedInvite || !isGuildInvite(matchedInvite)) {
        setAutomodLogRuleLabel(labelWithoutPing);
        return;
      }
      const guildName = matchedInvite.guild?.name ?? "";
      if (!guildName) {
        setAutomodLogRuleLabel(labelWithoutPing);
        return;
      }
      const haystack = guildName.toLowerCase();
      const anyMatch = keywords.some((k) => haystack.includes(k.toLowerCase()));
      if (!anyMatch) {
        setAutomodLogRuleLabel(labelWithoutPing);
        return;
      }
    }

    const sent = await sendStaffModerationAlert(pluginData, msg, reason, {
      channelId: actionConfig.channel,
      ping: actionConfig.ping,
      cooldownSeconds: actionConfig.cooldown_seconds,
      ruleName: prettyName || ruleName || "",
      matchedInvite,
    });

    if (sent) {
      matchResult.automodActionsExecutedForLog?.push("staff_alert");
    }

    if (useInviteStaffLogLabels) {
      setAutomodLogRuleLabel(sent ? ruleDisplayName : labelWithoutPing);
    }
  },
});
