import {
  ActionRowBuilder,
  APIEmbed,
  ButtonBuilder,
  ButtonStyle,
  Message,
  MessageActionRowComponentBuilder,
} from "discord.js";
import { GuildPluginData } from "vety";
import { v4 as uuidv4 } from "uuid";
import { MINUTES, createDisabledButtonRow, noop, resolveMember, resolveUser, UnknownUser } from "../../../utils.js";
import { ModActionsPlugin } from "../../ModActions/ModActionsPlugin.js";
import { getUserInfoEmbed } from "./getUserInfoEmbed.js";
import { UtilityPluginType } from "../types.js";

const BUTTON_PREFIX = "utility_userinfo_cases";

export function buildUserInfoCasesButtonRow(
  sessionId: string,
  userId: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${BUTTON_PREFIX}:${sessionId}:${userId}`)
      .setLabel("Cases")
      .setStyle(ButtonStyle.Secondary),
  );
}

export type PreparedUserInfoCasesPayload = {
  embeds: APIEmbed[];
  components?: ActionRowBuilder<MessageActionRowComponentBuilder>[];
  sessionId: string | null;
  targetUserId: string;
  buttonRow?: ActionRowBuilder<MessageActionRowComponentBuilder>;
};

export async function prepareUserInfoCasesPayload(
  pluginData: GuildPluginData<UtilityPluginType>,
  userId: string,
  compact: boolean,
): Promise<PreparedUserInfoCasesPayload | null> {
  const result = await getUserInfoEmbed(pluginData, userId, compact);
  if (!result) return null;
  const { embed, hasAnyCase } = result;
  if (!hasAnyCase) {
    return { embeds: [embed], sessionId: null, targetUserId: userId };
  }
  const sessionId = uuidv4();
  const buttonRow = buildUserInfoCasesButtonRow(sessionId, userId);
  return {
    embeds: [embed],
    components: [buttonRow],
    sessionId,
    targetUserId: userId,
    buttonRow,
  };
}

export function attachUserInfoCasesButtonCollector(
  pluginData: GuildPluginData<UtilityPluginType>,
  message: Message,
  sessionId: string,
  targetUserId: string,
  invokerUserId: string,
  buttonRow: ActionRowBuilder<MessageActionRowComponentBuilder>,
  timeoutMs = 15 * MINUTES,
): void {
  const collector = message.createMessageComponentCollector({
    idle: timeoutMs,
    filter: (i) => i.customId.startsWith(`${BUTTON_PREFIX}:${sessionId}:`),
  });

  collector.on("collect", async (interaction) => {
    if (!interaction.isButton()) return;
    if (interaction.user.id !== invokerUserId) {
      await interaction.reply({ content: "You cannot use this button.", ephemeral: true }).catch(noop);
      return;
    }
    const target =
      (await resolveMember(pluginData.client, pluginData.guild, targetUserId)) ||
      (await resolveUser(pluginData.client, targetUserId, "Utility:attachUserInfoCasesButtonCollector"));
    if (target instanceof UnknownUser) {
      await interaction.reply({ content: "User not found.", ephemeral: true }).catch(noop);
      return;
    }
    await pluginData.getPlugin(ModActionsPlugin).showUserCasesCompact(interaction, target);
  });

  collector.on("end", () => {
    message.edit({ components: [createDisabledButtonRow(buttonRow)] }).catch(noop);
  });
}
