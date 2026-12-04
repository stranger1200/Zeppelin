import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  GuildMember,
  Invite,
  MessageActionRowComponentBuilder,
  MessageComponentInteraction,
  MessageFlags,
  ModalBuilder,
  Snowflake,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { GuildPluginData, Vety } from "vety";
import { v4 as uuidv4 } from "uuid";
import { hasPermission } from "../../../pluginUtils.js";
import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { LogsPlugin } from "../../Logs/LogsPlugin.js";
import { ModActionsPlugin } from "../../ModActions/ModActionsPlugin.js";
import { UtilityPlugin } from "../../Utility/UtilityPlugin.js";
import {
  createDisabledButtonRow,
  isGuildInvite,
  noop,
  renderUsername,
  resolveMember,
  resolveUser,
  UnknownUser,
} from "../../../utils.js";
import { resolveCaseSnippets } from "../../../utils/resolveCaseSnippets.js";
import { AutomodPluginType } from "../types.js";

const COLLECTOR_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const MODAL_TIMEOUT_MS = 120_000;
const CONFIRM_TIMEOUT_MS = 30_000;

const ID_PREFIX = "automod_staff_alert";

/** Stale Automod `pluginData` from when the alert was sent breaks `getPlugin` after a guild reload; resolve current data per interaction. */
function getFreshAutomodPluginData(vety: Vety, guildId: Snowflake): GuildPluginData<AutomodPluginType> | null {
  const bundle = vety.getLoadedGuild(guildId);
  const automodLoaded = bundle?.loadedPlugins.get("automod");
  const pd = automodLoaded?.pluginData;
  return pd ? (pd as GuildPluginData<AutomodPluginType>) : null;
}

/** `hasPermission` needs raw `GuildPluginData`, not `getPlugin()`'s public API object. */
function getFreshGuildPluginDataByName(
  vety: Vety,
  guildId: Snowflake,
  pluginName: string,
): GuildPluginData<any> | null {
  const bundle = vety.getLoadedGuild(guildId);
  const entry = bundle?.loadedPlugins.get(pluginName);
  return entry?.pluginData ?? null;
}

async function fetchInteractionActor(interaction: MessageComponentInteraction): Promise<GuildMember | null> {
  const guild = interaction.guild;
  if (!guild) return null;
  return guild.members.fetch(interaction.user.id).catch(() => null);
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
  const cooldownExpiry = pluginData.state.staffAlertCooldowns.get(contentKey);
  if (cooldownExpiry && cooldownExpiry > now) return false;
  pluginData.state.staffAlertCooldowns.set(contentKey, now + cooldownSeconds * 1000);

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
        value: `<@${savedMessage.user_id}> (${username}, \`${savedMessage.user_id}\`)`,
        inline: false,
      },
      { name: "Reason", value: reason.slice(0, 1000), inline: false },
    );

  if (ruleName) {
    embed.addFields({ name: "Rule", value: ruleName, inline: false });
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
    embed.addFields({ name: "Invite info", value: lines.join("\n"), inline: false });
  }

  const alertId = uuidv4();
  const row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${ID_PREFIX}:ban:${alertId}:${savedMessage.user_id}`)
      .setLabel("Ban")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`${ID_PREFIX}:disregard:${alertId}`)
      .setLabel("Disregard")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`${ID_PREFIX}:userinfo:${alertId}:${savedMessage.user_id}`)
      .setLabel("User Info")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${ID_PREFIX}:cases:${alertId}:${savedMessage.user_id}`)
      .setLabel("Cases")
      .setStyle(ButtonStyle.Secondary),
  );

  const alertMessage = await alertChannel
    .send({
      content: ping ?? undefined,
      embeds: [embed.toJSON()],
      components: [row],
      ...(ping ? { allowedMentions: { parse: ["everyone", "users", "roles"] as const } } : {}),
    })
    .catch(() => null);

  if (!alertMessage) return false;

  const vety = pluginData.getVetyInstance() as Vety;
  const guildId = pluginData.guild.id as Snowflake;
  const logRuleName = ruleName || "—";

  const collector = alertMessage.createMessageComponentCollector({ time: COLLECTOR_TIMEOUT_MS });

  collector.on("collect", async (interaction) => {
    const freshPd = getFreshAutomodPluginData(vety, guildId);
    if (!freshPd) {
      await interaction
        .reply({
          content: "This server is reloading; please try again in a moment.",
          flags: MessageFlags.Ephemeral,
        })
        .catch(noop);
      return;
    }

    const logs = freshPd.getPlugin(LogsPlugin);
    const { customId } = interaction;

    if (customId.startsWith(`${ID_PREFIX}:disregard:${alertId}`)) {
      if (!interaction.inGuild()) return;
      const disregardActor = await fetchInteractionActor(interaction);
      if (!disregardActor) {
        await interaction
          .reply({ content: "Couldn't resolve you as a member of this server.", flags: MessageFlags.Ephemeral })
          .catch(noop);
        return;
      }
      const canDisregard = await freshPd
        .getPlugin(ModActionsPlugin)
        .hasBanPermission(disregardActor, interaction.channelId);
      if (!canDisregard) {
        await interaction
          .reply({
            content: "You don't have permission to dismiss this alert.",
            flags: MessageFlags.Ephemeral,
          })
          .catch(noop);
        return;
      }

      await interaction.deferUpdate().catch(noop);
      await logs
        .logAutomodStaffAlertAction({
          modId: interaction.user.id,
          savedMessage,
          reason,
          actionSummary: "Disregarded",
          ruleName: logRuleName,
        })
        .catch(noop);
      await alertMessage.delete().catch(noop);
      collector.stop("actioned");
      return;
    }

    if (customId.startsWith(`${ID_PREFIX}:userinfo:${alertId}:`)) {
      if (!interaction.inGuild()) return;
      const userInfoActor = await fetchInteractionActor(interaction);
      if (!userInfoActor) {
        await interaction
          .reply({ content: "Couldn't resolve you as a member of this server.", flags: MessageFlags.Ephemeral })
          .catch(noop);
        return;
      }
      const utilityData = getFreshGuildPluginDataByName(vety, guildId, "utility");
      if (!utilityData) {
        await interaction
          .reply({ content: "The utility plugin isn't available on this server.", flags: MessageFlags.Ephemeral })
          .catch(noop);
        return;
      }
      if (
        !(await hasPermission(utilityData, "can_userinfo", {
          channel: interaction.channel,
          member: userInfoActor,
        }))
      ) {
        await interaction
          .reply({
            content: "You don't have permission to view user info.",
            flags: MessageFlags.Ephemeral,
          })
          .catch(noop);
        return;
      }

      const targetUserId = customId.split(":")[3];
      try {
        const utility = freshPd.getPlugin(UtilityPlugin);
        const payload = await utility.prepareUserInfoCasesPayload(targetUserId as Snowflake, false);
        if (payload) {
          await interaction.reply({
            embeds: payload.embeds,
            components: payload.components,
            flags: MessageFlags.Ephemeral,
          });
          const replyMsg = await interaction.fetchReply();
          if (payload.sessionId && payload.buttonRow) {
            utility.attachUserInfoCasesButtonCollector(
              replyMsg,
              payload.sessionId,
              payload.targetUserId,
              interaction.user.id,
              payload.buttonRow,
            );
          }
        } else {
          await interaction.reply({ content: "Could not fetch user info.", flags: MessageFlags.Ephemeral });
        }
      } catch {
        await interaction.reply({ content: "Could not fetch user info.", flags: MessageFlags.Ephemeral }).catch(noop);
      }
      return;
    }

    if (customId.startsWith(`${ID_PREFIX}:cases:${alertId}:`)) {
      if (!interaction.inGuild()) return;
      const casesActor = await fetchInteractionActor(interaction);
      if (!casesActor) {
        await interaction
          .reply({ content: "Couldn't resolve you as a member of this server.", flags: MessageFlags.Ephemeral })
          .catch(noop);
        return;
      }
      const modActionsDataForCases = getFreshGuildPluginDataByName(vety, guildId, "mod_actions");
      if (!modActionsDataForCases) {
        await interaction
          .reply({ content: "The mod_actions plugin isn't available on this server.", flags: MessageFlags.Ephemeral })
          .catch(noop);
        return;
      }
      if (
        !(await hasPermission(modActionsDataForCases, "can_view", {
          channel: interaction.channel,
          member: casesActor,
        }))
      ) {
        await interaction
          .reply({
            content: "You don't have permission to view cases.",
            flags: MessageFlags.Ephemeral,
          })
          .catch(noop);
        return;
      }

      const targetUserId = customId.split(":")[3];
      const target =
        (await resolveMember(freshPd.client, freshPd.guild, targetUserId)) ||
        (await resolveUser(freshPd.client, targetUserId, "Automod:sendStaffModerationAlert:cases"));

      if (target instanceof UnknownUser) {
        await interaction.reply({ content: "User not found.", flags: MessageFlags.Ephemeral }).catch(noop);
        return;
      }

      await freshPd.getPlugin(ModActionsPlugin).showUserCasesCompact(interaction, target);
      return;
    }

    if (customId.startsWith(`${ID_PREFIX}:ban:${alertId}:`)) {
      if (!interaction.isButton()) return;
      if (!interaction.inGuild()) return;

      const banningMember = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
      if (!banningMember) {
        await interaction
          .reply({ content: "Couldn't resolve you as a member of this server.", flags: MessageFlags.Ephemeral })
          .catch(noop);
        return;
      }
      const canBan = await freshPd.getPlugin(ModActionsPlugin).hasBanPermission(banningMember, interaction.channelId);
      if (!canBan) {
        await interaction
          .reply({
            content: "You don't have permission to ban members here.",
            flags: MessageFlags.Ephemeral,
          })
          .catch(noop);
        return;
      }

      const targetUserId = customId.split(":")[3];
      const modalId = `automod_staff_ban_modal:${interaction.id}`;
      const modal = new ModalBuilder().setCustomId(modalId).setTitle("Ban User");
      const reasonInput = new TextInputBuilder()
        .setCustomId("reason")
        .setLabel("Ban Reason (Optional)")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(500);
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(reasonInput));

      await interaction.showModal(modal);
      const modalResult = await interaction
        .awaitModalSubmit({ time: MODAL_TIMEOUT_MS, filter: (i) => i.customId === modalId })
        .catch(() => null);

      if (!modalResult) return;

      const banReason = modalResult.fields.getTextInputValue("reason").trim() || undefined;
      const targetUser = await resolveUser(freshPd.client, targetUserId, "Automod:sendStaffModerationAlert:ban");
      const targetUsername = renderUsername(targetUser);
      const reasonDisplay = banReason ? `**Reason:** ${banReason}` : "*No reason provided*";

      const confirmId = uuidv4();
      const confirmRow = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`automod_staff_ban_confirm:yes:${confirmId}`)
          .setLabel("Ban")
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`automod_staff_ban_confirm:no:${confirmId}`)
          .setLabel("Cancel")
          .setStyle(ButtonStyle.Secondary),
      );

      await modalResult.reply({
        content: `Ban **${targetUsername}** (\`${targetUserId}\`)?\n${reasonDisplay}`,
        components: [confirmRow],
        flags: MessageFlags.Ephemeral,
      });

      const confirmMsg = await modalResult.fetchReply();
      const confirmCollector = confirmMsg.createMessageComponentCollector({
        time: CONFIRM_TIMEOUT_MS,
        filter: (i) => i.user.id === modalResult.user.id && i.customId.endsWith(`:${confirmId}`),
      });

      confirmCollector.on("collect", async (confirmInteraction) => {
        confirmCollector.stop("actioned");

        if (confirmInteraction.customId.startsWith("automod_staff_ban_confirm:no:")) {
          await confirmInteraction.update({ components: [createDisabledButtonRow(confirmRow)] }).catch(noop);
          return;
        }

        if (confirmInteraction.customId.startsWith("automod_staff_ban_confirm:yes:")) {
          await confirmInteraction.deferUpdate().catch(noop);
          const banFreshPd = getFreshAutomodPluginData(vety, guildId);
          if (!banFreshPd) {
            await modalResult
              .editReply({
                content: "This server reloaded; ban was not applied. Try again from a new alert.",
                components: [],
              })
              .catch(noop);
            return;
          }
          const banModActions = banFreshPd.getPlugin(ModActionsPlugin);
          const banLogs = banFreshPd.getPlugin(LogsPlugin);
          const confirmer = await banFreshPd.guild.members.fetch(confirmInteraction.user.id).catch(() => null);
          if (!confirmer || !(await banModActions.hasBanPermission(confirmer, confirmInteraction.channelId))) {
            await modalResult
              .editReply({ content: "You don't have permission to ban members here anymore.", components: [] })
              .catch(noop);
            return;
          }
          try {
            // Expand {{snippet}} placeholders like the mod menu ban action does (no-op without CaseSnippets)
            const expandedBanReason = banReason ? await resolveCaseSnippets(banFreshPd.guild.id, banReason) : undefined;
            const result = await banModActions.banUserId(targetUserId, expandedBanReason, expandedBanReason, {
              caseArgs: { modId: confirmInteraction.user.id },
            });

            if (result.status === "failed") {
              await modalResult.editReply({ content: `Failed to ban: ${result.error}`, components: [] }).catch(noop);
              return;
            }

            const notifyText = result.notifyResult.text ? ` (${result.notifyResult.text})` : "";
            await modalResult
              .editReply({
                content: `Banned **${targetUsername}** (Case #${result.case.case_number})${notifyText}`,
                components: [],
              })
              .catch(noop);

            await banLogs
              .logAutomodStaffAlertAction({
                modId: confirmInteraction.user.id,
                savedMessage,
                reason,
                actionSummary: `Ban from alert (case #${result.case.case_number})`,
                ruleName: logRuleName,
              })
              .catch(noop);

            await alertMessage.delete().catch(noop);
            collector.stop("actioned");
          } catch {
            await modalResult.editReply({ content: "An error occurred while banning.", components: [] }).catch(noop);
          }
        }
      });

      confirmCollector.on("end", (_, endReason) => {
        if (endReason !== "actioned") {
          modalResult.editReply({ components: [createDisabledButtonRow(confirmRow)] }).catch(noop);
        }
      });
    }
  });

  collector.on("end", (_, endReason) => {
    if (endReason !== "actioned" && endReason !== "messageDelete") {
      alertMessage.edit({ components: [createDisabledButtonRow(row)] }).catch(noop);
    }
  });

  return true;
}
