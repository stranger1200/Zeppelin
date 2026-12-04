import {
  ActionRowBuilder,
  APIEmbed,
  ButtonBuilder,
  ButtonStyle,
  Message,
  MessageActionRowComponentBuilder,
  RepliableInteraction,
} from "discord.js";
import { GuildPluginData } from "vety";
import { v4 as uuidv4 } from "uuid";
import { logger } from "../../../logger.js";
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

/** Interaction tokens expire after 15 minutes; end the collector before that so the buttons can still be disabled. */
const INTERACTION_TOKEN_SAFE_LIFETIME = 14 * MINUTES;

/**
 * @param sourceInteraction Pass the interaction that sent `message` when it is an interaction reply (e.g. ephemeral):
 * ephemeral messages can't be edited with `message.edit()`, only through the interaction token.
 */
export function attachUserInfoCasesButtonCollector(
  pluginData: GuildPluginData<UtilityPluginType>,
  message: Message,
  sessionId: string,
  targetUserId: string,
  invokerUserId: string,
  buttonRow: ActionRowBuilder<MessageActionRowComponentBuilder>,
  timeoutMs = 15 * MINUTES,
  sourceInteraction?: RepliableInteraction | null,
): void {
  const collector = message.createMessageComponentCollector({
    idle: timeoutMs,
    ...(sourceInteraction ? { time: INTERACTION_TOKEN_SAFE_LIFETIME } : {}),
    filter: (i) => i.customId.startsWith(`${BUTTON_PREFIX}:${sessionId}:`),
  });

  collector.on("collect", async (interaction) => {
    try {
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
    } catch (err) {
      logger.warn(`attachUserInfoCasesButtonCollector: error handling Cases button: ${err}`);
    }
  });

  collector.on("end", async () => {
    const payload = { components: [createDisabledButtonRow(buttonRow)] };
    if (sourceInteraction) {
      const ok = await sourceInteraction.editReply({ ...payload, message: message.id }).then(
        () => true,
        () => false,
      );
      if (ok) return;
    }
    await message.edit(payload).catch(noop);
  });
}
