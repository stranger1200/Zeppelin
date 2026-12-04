import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  DiscordAPIError,
  EmbedBuilder,
  Guild,
  GuildMember,
  Invite,
  MessageActionRowComponentBuilder,
  MessageComponentInteraction,
  MessageFlags,
  ModalBuilder,
  PermissionsBitField,
  Snowflake,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { GuildPluginData, helpers, Vety } from "vety";
import { v4 as uuidv4 } from "uuid";
import { logger } from "../../../logger.js";
import { canActOn, hasPermission } from "../../../pluginUtils.js";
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

const { getMemberLevel } = helpers;

const COLLECTOR_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const MODAL_TIMEOUT_MS = 120_000;
const CONFIRM_TIMEOUT_MS = 30_000;

const ID_PREFIX = "automod_staff_alert";

/** Discord embed limits */
const EMBED_FIELD_VALUE_MAX = 1024;

/** Unknown Interaction / Interaction has already been acknowledged: expected races, not worth logging. */
const IGNORED_INTERACTION_ERROR_CODES = new Set<number | string>([10062, 40060]);
const UNKNOWN_MEMBER_ERROR_CODE = 10007;
const UNKNOWN_USER_ERROR_CODE = 10013;
const UNKNOWN_BAN_ERROR_CODE = 10026;

const ALREADY_HANDLED_TEXT = "This alert has already been handled.";
const BAN_IN_PROGRESS_TEXT = "A ban from this alert is already in progress.";

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Swallow expected interaction races; log anything else so it doesn't become an unhandled rejection. */
function handleInteractionError(context: string, err: unknown): void {
  if (err instanceof DiscordAPIError && IGNORED_INTERACTION_ERROR_CODES.has(err.code)) return;
  logger.warn(`Automod staff alert: ${context} failed: ${err}`);
}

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

/**
 * Target member for the hierarchy check. `null` means the user is not in the server (banning by id is fine).
 * Throws on any other error so callers fail closed instead of skipping the hierarchy check.
 */
async function fetchTargetMember(guild: Guild, userId: Snowflake, force: boolean): Promise<GuildMember | null> {
  if (!force) {
    const cached = guild.members.cache.get(userId);
    if (cached) return cached;
  }
  try {
    return await guild.members.fetch({ user: userId, force });
  } catch (err) {
    if (
      err instanceof DiscordAPIError &&
      (err.code === UNKNOWN_MEMBER_ERROR_CODE || err.code === UNKNOWN_USER_ERROR_CODE)
    ) {
      return null;
    }
    throw err;
  }
}

/** Returns a refusal message if `actor` may not ban `targetUserId` due to role hierarchy, else `null`. */
async function getHierarchyRefusal(
  pluginData: GuildPluginData<AutomodPluginType>,
  actor: GuildMember,
  targetUserId: Snowflake,
  force: boolean,
): Promise<string | null> {
  let targetMember: GuildMember | null;
  try {
    targetMember = await fetchTargetMember(pluginData.guild, targetUserId, force);
  } catch (err) {
    logger.warn(`Automod staff alert: failed to fetch ban target ${targetUserId}: ${err}`);
    return "Couldn't verify the target's permission level; ban was not applied. Please try again.";
  }
  // Target left the server: no hierarchy to check, banning by user id is fine
  if (!targetMember) return null;
  if (canActOn(pluginData, actor, targetMember)) return null;
  if (targetMember.id === pluginData.client.user?.id) return "Cannot ban the bot.";
  if (
    targetMember.id === targetMember.guild.ownerId ||
    targetMember.permissions.has(PermissionsBitField.Flags.Administrator)
  ) {
    return "Cannot ban the server owner or an administrator.";
  }
  const ourLevel = getMemberLevel(pluginData, actor);
  const targetLevel = getMemberLevel(pluginData, targetMember);
  return `Cannot ban: target permission level is equal or higher to yours, ${targetLevel} >= ${ourLevel}`;
}

/** `true` if already banned, `false` if not, `null` if it couldn't be determined. */
async function isAlreadyBanned(guild: Guild, userId: Snowflake): Promise<boolean | null> {
  try {
    await guild.bans.fetch({ user: userId, force: true });
    return true;
  } catch (err) {
    if (err instanceof DiscordAPIError && err.code === UNKNOWN_BAN_ERROR_CODE) return false;
    logger.warn(`Automod staff alert: failed to check existing ban for ${userId}: ${err}`);
    return null;
  }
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
    .catch((err) => {
      logger.warn(`Automod staff alert: failed to post alert in ${channelId}: ${err}`);
      return null;
    });

  if (!alertMessage) return false;

  const vety = pluginData.getVetyInstance() as Vety;
  const guildId = pluginData.guild.id as Snowflake;
  const logRuleName = ruleName || "—";

  const collector = alertMessage.createMessageComponentCollector({ time: COLLECTOR_TIMEOUT_MS });

  /**
   * Per-alert state. JS is single-threaded, so a check followed by a set with no `await` in between is atomic.
   * `handled`: set by a successful ban or by Disregard; later clicks / open modals / confirms are refused.
   * `banInProgress`: only one ban runs at a time for this alert.
   */
  let handled = false;
  let banInProgress = false;

  const finishAlert = async () => {
    const deleted = await alertMessage
      .delete()
      .then(() => true)
      .catch(() => false);
    if (!deleted) {
      await alertMessage.edit({ components: [createDisabledButtonRow(row)] }).catch(noop);
    }
    collector.stop("actioned");
  };

  const replyEphemeral = (interaction: MessageComponentInteraction, content: string, context: string) =>
    interaction
      .reply({ content, flags: MessageFlags.Ephemeral })
      .then(noop)
      .catch((err) => handleInteractionError(context, err));

  collector.on("collect", async (interaction) => {
    try {
      const freshPd = getFreshAutomodPluginData(vety, guildId);
      if (!freshPd) {
        await replyEphemeral(interaction, "This server is reloading; please try again in a moment.", "reload reply");
        return;
      }

      const logs = freshPd.getPlugin(LogsPlugin);
      const { customId } = interaction;

      if (customId.startsWith(`${ID_PREFIX}:disregard:${alertId}`)) {
        if (!interaction.inGuild()) return;
        if (handled) {
          await replyEphemeral(interaction, ALREADY_HANDLED_TEXT, "disregard reply");
          return;
        }
        const disregardActor = await fetchInteractionActor(interaction);
        if (!disregardActor) {
          await replyEphemeral(interaction, "Couldn't resolve you as a member of this server.", "disregard reply");
          return;
        }
        const canDisregard = await freshPd
          .getPlugin(ModActionsPlugin)
          .hasBanPermission(disregardActor, interaction.channelId);
        if (!canDisregard) {
          await replyEphemeral(interaction, "You don't have permission to dismiss this alert.", "disregard reply");
          return;
        }

        // Re-check after the awaits above, then claim the alert with no await in between
        if (handled) {
          await replyEphemeral(interaction, ALREADY_HANDLED_TEXT, "disregard reply");
          return;
        }
        if (banInProgress) {
          await replyEphemeral(interaction, BAN_IN_PROGRESS_TEXT, "disregard reply");
          return;
        }
        handled = true;

        await interaction.deferUpdate().catch((err) => handleInteractionError("disregard deferUpdate", err));
        await logs
          .logAutomodStaffAlertAction({
            modId: interaction.user.id,
            savedMessage,
            reason,
            actionSummary: "Disregarded",
            ruleName: logRuleName,
          })
          .catch(noop);
        await finishAlert();
        return;
      }

      if (customId.startsWith(`${ID_PREFIX}:userinfo:${alertId}:`)) {
        if (!interaction.inGuild()) return;
        // Lookups below can exceed the 3s interaction window, so acknowledge first
        try {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        } catch (err) {
          handleInteractionError("userinfo deferReply", err);
          return;
        }
        const editUserInfoReply = (content: string) =>
          interaction
            .editReply({ content })
            .then(noop)
            .catch((err) => handleInteractionError("userinfo editReply", err));

        const userInfoActor = await fetchInteractionActor(interaction);
        if (!userInfoActor) {
          await editUserInfoReply("Couldn't resolve you as a member of this server.");
          return;
        }
        const utilityData = getFreshGuildPluginDataByName(vety, guildId, "utility");
        if (!utilityData) {
          await editUserInfoReply("The utility plugin isn't available on this server.");
          return;
        }
        if (
          !(await hasPermission(utilityData, "can_userinfo", {
            channel: interaction.channel,
            member: userInfoActor,
          }))
        ) {
          await editUserInfoReply("You don't have permission to view user info.");
          return;
        }

        const targetUserId = customId.split(":")[3];
        try {
          const utility = freshPd.getPlugin(UtilityPlugin);
          const payload = await utility.prepareUserInfoCasesPayload(targetUserId as Snowflake, false);
          if (!payload) {
            await editUserInfoReply("Could not fetch user info.");
            return;
          }
          const replyMsg = await interaction.editReply({
            embeds: payload.embeds,
            components: payload.components,
          });
          if (payload.sessionId && payload.buttonRow) {
            utility.attachUserInfoCasesButtonCollector(
              replyMsg,
              payload.sessionId,
              payload.targetUserId,
              interaction.user.id,
              payload.buttonRow,
              undefined,
              interaction,
            );
          }
        } catch (err) {
          handleInteractionError("userinfo", err);
          await editUserInfoReply("Could not fetch user info.");
        }
        return;
      }

      if (customId.startsWith(`${ID_PREFIX}:cases:${alertId}:`)) {
        if (!interaction.inGuild()) return;
        const casesActor = await fetchInteractionActor(interaction);
        if (!casesActor) {
          await replyEphemeral(interaction, "Couldn't resolve you as a member of this server.", "cases reply");
          return;
        }
        const modActionsDataForCases = getFreshGuildPluginDataByName(vety, guildId, "mod_actions");
        if (!modActionsDataForCases) {
          await replyEphemeral(interaction, "The mod_actions plugin isn't available on this server.", "cases reply");
          return;
        }
        if (
          !(await hasPermission(modActionsDataForCases, "can_view", {
            channel: interaction.channel,
            member: casesActor,
          }))
        ) {
          await replyEphemeral(interaction, "You don't have permission to view cases.", "cases reply");
          return;
        }

        const targetUserId = customId.split(":")[3];
        const target =
          (await resolveMember(freshPd.client, freshPd.guild, targetUserId)) ||
          (await resolveUser(freshPd.client, targetUserId, "Automod:sendStaffModerationAlert:cases"));

        if (target instanceof UnknownUser) {
          await replyEphemeral(interaction, "User not found.", "cases reply");
          return;
        }

        await freshPd
          .getPlugin(ModActionsPlugin)
          .showUserCasesCompact(interaction, target)
          .catch((err) => handleInteractionError("cases", err));
        return;
      }

      if (customId.startsWith(`${ID_PREFIX}:ban:${alertId}:`)) {
        if (!interaction.isButton()) return;
        if (!interaction.inGuild()) return;

        if (handled) {
          await replyEphemeral(interaction, ALREADY_HANDLED_TEXT, "ban reply");
          return;
        }
        if (banInProgress) {
          await replyEphemeral(interaction, BAN_IN_PROGRESS_TEXT, "ban reply");
          return;
        }

        const targetUserId = customId.split(":")[3] as Snowflake;

        const banningMember = await fetchInteractionActor(interaction);
        if (!banningMember) {
          await replyEphemeral(interaction, "Couldn't resolve you as a member of this server.", "ban reply");
          return;
        }
        const canBan = await freshPd.getPlugin(ModActionsPlugin).hasBanPermission(banningMember, interaction.channelId);
        if (!canBan) {
          await replyEphemeral(interaction, "You don't have permission to ban members here.", "ban reply");
          return;
        }
        // Cache-first here: the modal must be shown within the 3s interaction window
        const clickHierarchyRefusal = await getHierarchyRefusal(freshPd, banningMember, targetUserId, false);
        if (clickHierarchyRefusal) {
          await replyEphemeral(interaction, clickHierarchyRefusal, "ban reply");
          return;
        }

        const modalId = `automod_staff_ban_modal:${interaction.id}`;
        const modal = new ModalBuilder().setCustomId(modalId).setTitle("Ban User");
        const reasonInput = new TextInputBuilder()
          .setCustomId("reason")
          .setLabel("Ban Reason (Optional)")
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(500);
        modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(reasonInput));

        try {
          await interaction.showModal(modal);
        } catch (err) {
          handleInteractionError("ban showModal", err);
          return;
        }
        const modalResult = await interaction
          .awaitModalSubmit({ time: MODAL_TIMEOUT_MS, filter: (i) => i.customId === modalId })
          .catch(() => null);

        if (!modalResult) return;

        try {
          await modalResult.deferReply({ flags: MessageFlags.Ephemeral });
        } catch (err) {
          handleInteractionError("ban modal deferReply", err);
          return;
        }
        const editModalReply = (content: string, components: ActionRowBuilder<MessageActionRowComponentBuilder>[]) =>
          modalResult
            .editReply({ content, components })
            .then(noop)
            .catch((err) => handleInteractionError("ban modal editReply", err));

        if (handled) {
          await editModalReply(ALREADY_HANDLED_TEXT, []);
          return;
        }

        const modalPd = getFreshAutomodPluginData(vety, guildId);
        if (!modalPd) {
          await editModalReply("This server reloaded; ban was not applied. Try again from a new alert.", []);
          return;
        }
        const submitter = await modalPd.guild.members.fetch(modalResult.user.id).catch(() => null);
        if (!submitter) {
          await editModalReply("Couldn't resolve you as a member of this server.", []);
          return;
        }
        const submitHierarchyRefusal = await getHierarchyRefusal(modalPd, submitter, targetUserId, true);
        if (submitHierarchyRefusal) {
          await editModalReply(submitHierarchyRefusal, []);
          return;
        }

        const banReason = modalResult.fields.getTextInputValue("reason").trim() || undefined;
        const targetUser = await resolveUser(modalPd.client, targetUserId, "Automod:sendStaffModerationAlert:ban");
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

        let confirmMsg;
        try {
          confirmMsg = await modalResult.editReply({
            content: `Ban **${targetUsername}** (\`${targetUserId}\`)?\n${reasonDisplay}`,
            components: [confirmRow],
          });
        } catch (err) {
          handleInteractionError("ban confirm prompt", err);
          return;
        }

        const confirmCollector = confirmMsg.createMessageComponentCollector({
          time: CONFIRM_TIMEOUT_MS,
          filter: (i) => i.user.id === modalResult.user.id && i.customId.endsWith(`:${confirmId}`),
        });

        confirmCollector.on("collect", async (confirmInteraction) => {
          try {
            confirmCollector.stop("actioned");

            if (confirmInteraction.customId.startsWith("automod_staff_ban_confirm:no:")) {
              await confirmInteraction
                .update({ components: [createDisabledButtonRow(confirmRow)] })
                .catch((err) => handleInteractionError("ban cancel", err));
              return;
            }

            if (!confirmInteraction.customId.startsWith("automod_staff_ban_confirm:yes:")) return;

            await confirmInteraction
              .deferUpdate()
              .catch((err) => handleInteractionError("ban confirm deferUpdate", err));

            if (handled) {
              await editModalReply(ALREADY_HANDLED_TEXT, []);
              return;
            }
            if (banInProgress) {
              await editModalReply(BAN_IN_PROGRESS_TEXT, []);
              return;
            }
            banInProgress = true;
            try {
              const banFreshPd = getFreshAutomodPluginData(vety, guildId);
              if (!banFreshPd) {
                await editModalReply("This server reloaded; ban was not applied. Try again from a new alert.", []);
                return;
              }
              const banModActions = banFreshPd.getPlugin(ModActionsPlugin);
              const banLogs = banFreshPd.getPlugin(LogsPlugin);
              const confirmer = await banFreshPd.guild.members.fetch(confirmInteraction.user.id).catch(() => null);
              if (!confirmer || !(await banModActions.hasBanPermission(confirmer, confirmInteraction.channelId))) {
                await editModalReply("You don't have permission to ban members here anymore.", []);
                return;
              }
              const confirmHierarchyRefusal = await getHierarchyRefusal(banFreshPd, confirmer, targetUserId, true);
              if (confirmHierarchyRefusal) {
                await editModalReply(confirmHierarchyRefusal, []);
                return;
              }
              const alreadyBanned = await isAlreadyBanned(banFreshPd.guild, targetUserId);
              if (alreadyBanned === null) {
                await editModalReply("Couldn't check whether the user is already banned; ban was not applied.", []);
                return;
              }
              if (alreadyBanned) {
                await editModalReply(`**${targetUsername}** is already banned.`, []);
                return;
              }

              // Expand {{snippet}} placeholders like the mod menu ban action does (no-op without CaseSnippets)
              const expandedBanReason = banReason
                ? await resolveCaseSnippets(banFreshPd.guild.id, banReason)
                : undefined;
              const result = await banModActions.banUserId(targetUserId, expandedBanReason, expandedBanReason, {
                caseArgs: { modId: confirmInteraction.user.id },
              });

              if (result.status === "failed") {
                await editModalReply(`Failed to ban: ${result.error}`, []);
                return;
              }

              handled = true;

              const notifyText = result.notifyResult.text ? ` (${result.notifyResult.text})` : "";
              await editModalReply(`Banned **${targetUsername}** (Case #${result.case.case_number})${notifyText}`, []);

              await banLogs
                .logAutomodStaffAlertAction({
                  modId: confirmInteraction.user.id,
                  savedMessage,
                  reason,
                  actionSummary: `Ban from alert (case #${result.case.case_number})`,
                  ruleName: logRuleName,
                })
                .catch(noop);

              await finishAlert();
            } catch (err) {
              logger.warn(`Automod staff alert: ban of ${targetUserId} failed: ${err}`);
              await editModalReply("An error occurred while banning.", []);
            } finally {
              banInProgress = false;
            }
          } catch (err) {
            handleInteractionError("ban confirm", err);
          }
        });

        confirmCollector.on("end", (_, endReason) => {
          if (endReason !== "actioned") {
            modalResult
              .editReply({ components: [createDisabledButtonRow(confirmRow)] })
              .catch((err) => handleInteractionError("ban confirm timeout", err));
          }
        });
      }
    } catch (err) {
      handleInteractionError(`interaction ${interaction.customId}`, err);
    }
  });

  collector.on("end", (_, endReason) => {
    if (endReason !== "actioned" && endReason !== "messageDelete") {
      alertMessage.edit({ components: [createDisabledButtonRow(row)] }).catch(noop);
    }
  });

  return true;
}
