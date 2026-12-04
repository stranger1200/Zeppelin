import { GuildMember, MessageComponentInteraction, MessageFlags, User } from "discord.js";
import { GuildPluginData } from "vety";
import { hasPermission } from "../../../pluginUtils.js";
import { noop } from "../../../utils.js";
import { actualCasesCmd } from "../commands/cases/actualCasesCmd.js";
import { ModActionsPluginType } from "../types.js";

/**
 * Same compact embed output as `cases <user>` / `/mod cases`, for use from buttons etc.
 * Callers that do slow work first should `deferReply({ flags: Ephemeral })` themselves before it; an interaction
 * that was already acknowledged is reused as-is (the response then goes through `editReply`).
 */
export async function showUserCasesCompact(
  pluginData: GuildPluginData<ModActionsPluginType>,
  interaction: MessageComponentInteraction,
  target: GuildMember | User,
): Promise<void> {
  // Defer first: member fetch + permission check can take a while and Discord requires a response within 3s
  if (!interaction.deferred && !interaction.replied) {
    const deferred = await interaction.deferReply({ flags: MessageFlags.Ephemeral }).then(
      () => true,
      () => false,
    );
    if (!deferred) return;
  }

  // interaction.member may be a raw APIInteractionGuildMember; resolve a full GuildMember for permission checks
  const actingMember = await pluginData.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!actingMember) {
    await interaction.editReply({ content: "Could not resolve your member." }).catch(noop);
    return;
  }

  if (
    !(await hasPermission(pluginData, "can_view", {
      channel: interaction.channel,
      member: actingMember,
    }))
  ) {
    await interaction.editReply({ content: "You don't have permission to view cases." }).catch(noop);
    return;
  }

  try {
    await actualCasesCmd(
      pluginData,
      interaction,
      null,
      target,
      actingMember,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    );
  } catch {
    await interaction.editReply({ content: "Could not fetch cases." }).catch(noop);
  }
}
