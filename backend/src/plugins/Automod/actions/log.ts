import { Snowflake } from "discord.js";
import { z } from "zod";
import { isTruthy, unique } from "../../../utils.js";
import { LogsPlugin } from "../../Logs/LogsPlugin.js";
import { automodAction, automodMatchSummaryForDisplay, type AutomodTriggerMatchResult } from "../helpers.js";
import { buildAutomodRichLogMessageText } from "../functions/buildAutomodRichLogMessageText.js";

function getAutomodRichLogSource(matchResult: AutomodTriggerMatchResult): "forward" | "poll" | null {
  const t = (matchResult as AutomodTriggerMatchResult<{ type?: string }>).extra?.type;
  if (t === "forward" || t === "poll") return t;
  return null;
}

export const LogAction = automodAction({
  configSchema: z.boolean().default(true),

  async apply({ pluginData, contexts, ruleName, matchResult, prettyName }) {
    const users = unique(contexts.map((c) => c.user)).filter(isTruthy);
    const user = users[0];
    const ruleActions = pluginData.config.get().rules[ruleName].actions;
    const configActionKeys = Object.keys(ruleActions)
      .filter((k) => ruleActions[k] != null && ruleActions[k] !== false)
      .join(", ");
    const executed = matchResult.automodActionsExecutedForLog;
    // `log` runs before runAutomod pushes "log" onto this array; always include it in the displayed line.
    let actionsTaken: string;
    if (executed !== undefined) {
      const parts = executed.includes("log") ? [...executed] : [...executed, "log"];
      actionsTaken = parts.join(", ");
    } else {
      actionsTaken = configActionKeys;
    }
    const label = matchResult.automodLogRuleLabel;
    const displayNameFromConfig = prettyName?.trim() || "" || ruleName;
    const displayRule = label ?? displayNameFromConfig;
    const effectivePrettyName = label ?? prettyName;
    const summary = matchResult.summary ?? "";

    const ctx0 = contexts[0];
    const msg = ctx0?.message;
    const richSource = getAutomodRichLogSource(matchResult);

    if (richSource && msg && user) {
      const channel = pluginData.guild.channels.cache.get(msg.channel_id as Snowflake);
      if (channel?.isTextBased()) {
        const messageText = matchResult.richSourceBody ?? buildAutomodRichLogMessageText(msg, richSource);
        const reason = actionsTaken.trim().length > 0 ? `${summary}\nActions taken: **${actionsTaken}**` : summary;
        pluginData.getPlugin(LogsPlugin).logAutomodRichHit({
          rule: displayRule,
          prettyName: effectivePrettyName,
          user,
          users,
          channel,
          matchSummary: summary,
          actionsTaken,
          reason,
          message: msg,
          messageText,
          source: richSource,
        });
        return;
      }
    }

    pluginData.getPlugin(LogsPlugin).logAutomodAction({
      rule: displayRule,
      prettyName: effectivePrettyName,
      user,
      users,
      actionsTaken,
      matchSummary: automodMatchSummaryForDisplay(matchResult),
    });
  },
});
