import { GuildMember, MessageComponentInteraction, MessageFlags, User } from "discord.js";
import { GuildPluginData } from "vety";
import { hasPermission } from "../../../pluginUtils.js";
import { noop } from "../../../utils.js";
import { actualCasesCmd } from "../commands/cases/actualCasesCmd.js";
import { ModActionsPluginType } from "../types.js";

/** Same compact embed output as `cases <user>` / `/mod cases`, for use from buttons etc. */
export async function showUserCasesCompact(
  pluginData: GuildPluginData<ModActionsPluginType>,
  interaction: MessageComponentInteraction,
  target: GuildMember | User,
): Promise<void> {
  if (
    !(await hasPermission(pluginData, "can_view", {
      channel: interaction.channel,
      member: interaction.member,
    }))
  ) {
    await interaction
      .reply({ content: "You don't have permission to view cases.", flags: MessageFlags.Ephemeral })
      .catch(noop);
    return;
  }

  const actingMember = await pluginData.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!actingMember) {
    await interaction.reply({ content: "Could not resolve your member.", flags: MessageFlags.Ephemeral }).catch(noop);
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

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
