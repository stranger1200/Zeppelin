import { ChatInputCommandInteraction, Message } from "discord.js";
import { GuildPluginData } from "vety";
import { CommonPlugin } from "../plugins/Common/CommonPlugin.js";
import { getUnresolvedCaseSnippets } from "./resolveCaseSnippets.js";
import { waitForButtonConfirm } from "./waitForInteraction.js";

/**
 * If the reason contains {{name}} placeholders that don't resolve to a known snippet,
 * prompts the moderator with a confirmation button before continuing.
 * Returns true if the action should proceed, false if the moderator cancelled (or the prompt timed out),
 * in which case a cancellation message has already been sent.
 * Always returns true if the CaseSnippets plugin is not loaded for the guild.
 */
export async function confirmUnresolvedSnippets(
  pluginData: GuildPluginData<any>,
  reason: string | null | undefined,
  context: Message | ChatInputCommandInteraction,
  authorId: string,
): Promise<boolean> {
  if (!reason) {
    return true;
  }

  const unresolved = await getUnresolvedCaseSnippets(pluginData.guild.id, reason);
  if (unresolved.length === 0) {
    return true;
  }

  const snippetList = unresolved.map((n) => `\`{{${n}}}\``).join(", ");
  const label = unresolved.length === 1 ? "Snippet" : "Snippets";

  const confirmed = await waitForButtonConfirm(
    context,
    { content: `${label} not found: ${snippetList}. Continue anyway?` },
    { confirmText: "✓", cancelText: "✗", restrictToId: authorId },
  );

  if (!confirmed) {
    void pluginData.getPlugin(CommonPlugin).sendErrorMessage(context, "Action cancelled");
  }

  return confirmed;
}
