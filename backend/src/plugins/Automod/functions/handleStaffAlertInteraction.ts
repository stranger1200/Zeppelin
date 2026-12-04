import moment from "moment-timezone";
import { randomBytes } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonInteraction,
  DiscordAPIError,
  Guild,
  GuildMember,
  Interaction,
  Message,
  MessageActionRowComponentBuilder,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  PermissionsBitField,
  Snowflake,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { GuildPluginData, helpers, Vety } from "vety";
import {
  GuildAutomodStaffAlerts,
  isAutomodStaffAlertBanLockActive,
  isAutomodStaffAlertExpired,
} from "../../../data/GuildAutomodStaffAlerts.js";
import { AutomodStaffAlert } from "../../../data/entities/AutomodStaffAlert.js";
import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { logger } from "../../../logger.js";
import { canActOn, hasPermission } from "../../../pluginUtils.js";
import {
  createDisabledButtonRow,
  DBDateFormat,
  noop,
  renderUsername,
  resolveMember,
  resolveUser,
  UnknownUser,
} from "../../../utils.js";
import { resolveCaseSnippets } from "../../../utils/resolveCaseSnippets.js";
import { LogsPlugin } from "../../Logs/LogsPlugin.js";
import { ModActionsPlugin } from "../../ModActions/ModActionsPlugin.js";
import { UtilityPlugin } from "../../Utility/UtilityPlugin.js";
import { AutomodPluginType } from "../types.js";
import {
  buildStaffAlertButtonRow,
  buildStaffAlertConfirmRow,
  buildStaffAlertCustomId,
  getDisabledButtonRows,
  isLegacyStaffAlertCustomId,
  parseStaffAlertCustomId,
} from "./staffAlertComponents.js";

const { getMemberLevel } = helpers;

const CONFIRM_TIMEOUT_MS = 30_000;

/** Unknown Interaction / Interaction has already been acknowledged: expected races, not worth logging. */
const IGNORED_INTERACTION_ERROR_CODES = new Set<number | string>([10062, 40060]);
const UNKNOWN_MEMBER_ERROR_CODE = 10007;
const UNKNOWN_USER_ERROR_CODE = 10013;
const UNKNOWN_BAN_ERROR_CODE = 10026;

const ALREADY_HANDLED_TEXT = "This alert has already been handled.";
const BAN_IN_PROGRESS_TEXT = "A ban from this alert is already in progress.";
const EXPIRED_TEXT = "This alert has expired.";
const CONFIRM_EXPIRED_TEXT = "This confirmation has expired. Click **Ban** on the alert again.";
const ALERT_POSTING_TEXT = "This alert is still being posted; please try again in a moment.";
const GENERIC_ERROR_TEXT = "An error occurred while handling this alert.";

/** The alert row exists but its message id hasn't been saved yet (clicked right after posting). */
const ALERT_POSTING = "posting";

/**
 * A row still without a message id after this long was never finished (saving the message id failed, or the bot
 * stopped mid-post): treat it as expired instead of reporting "still being posted" until the alert expires.
 */
const ALERT_POSTING_GRACE_MS = 60_000;

type StaffAlertPluginData = GuildPluginData<AutomodPluginType>;

/** Swallow expected interaction races; log anything else so it doesn't become an unhandled rejection. */
function handleInteractionError(context: string, err: unknown): void {
  if (err instanceof DiscordAPIError && IGNORED_INTERACTION_ERROR_CODES.has(err.code)) return;
  logger.warn(`Automod staff alert: ${context} failed: ${err}`);
}

/** `hasPermission` needs raw `GuildPluginData`, not `getPlugin()`'s public API object. */
function getGuildPluginDataByName(pluginData: StaffAlertPluginData, pluginName: string): GuildPluginData<any> | null {
  const vety = pluginData.getVetyInstance() as Vety;
  const entry = vety.getLoadedGuild(pluginData.guild.id)?.loadedPlugins.get(pluginName);
  return entry?.pluginData ?? null;
}

function replyEphemeral(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  content: string,
  context: string,
): Promise<void> {
  return interaction
    .reply({ content, flags: MessageFlags.Ephemeral })
    .then(noop)
    .catch((err) => handleInteractionError(context, err));
}

/** Ephemeral message after the interaction was acknowledged with `deferUpdate` (`editReply` would edit the alert). */
function followUpEphemeral(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  content: string,
  context: string,
): Promise<void> {
  return interaction
    .followUp({ content, flags: MessageFlags.Ephemeral })
    .then(noop)
    .catch((err) => handleInteractionError(context, err));
}

/** Last-resort error message for errors that escaped a handler, whether or not it was acknowledged yet. */
function sendGenericErrorResponse(interaction: ButtonInteraction | ModalSubmitInteraction): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    return followUpEphemeral(interaction, GENERIC_ERROR_TEXT, "error followUp");
  }
  return replyEphemeral(interaction, GENERIC_ERROR_TEXT, "error reply");
}

async function disableMessageButtons(message: Message): Promise<void> {
  try {
    if (message.author?.id !== message.client.user.id) return;
    await message.edit({ components: getDisabledButtonRows(message) });
  } catch {
    // Message gone / no access: nothing to disable
  }
}

/**
 * Reply that an alert (or a confirmation) has expired. On the alert message, also disable its buttons;
 * on an ephemeral confirmation, replace the prompt.
 */
async function replyExpired(interaction: ButtonInteraction | ModalSubmitInteraction, text?: string): Promise<void> {
  if (interaction.isButton()) {
    if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
      await interaction
        .update({ content: text ?? CONFIRM_EXPIRED_TEXT, components: [] })
        .catch((err) => handleInteractionError("expired update", err));
      return;
    }
    await replyEphemeral(interaction, text ?? EXPIRED_TEXT, "expired reply");
    await disableMessageButtons(interaction.message);
    return;
  }
  await replyEphemeral(interaction, text ?? EXPIRED_TEXT, "expired reply");
}

/**
 * Loads an alert that can still be acted on, or `null` if it's missing (deleted by retention cleanup), expired,
 * or doesn't belong to the message the component is on. Returns {@link ALERT_POSTING} if the alert was clicked
 * before its message id was saved (it must not be treated as expired, or its buttons would be disabled), unless
 * the row is older than {@link ALERT_POSTING_GRACE_MS}: then saving the message id failed and it counts as expired.
 */
async function loadActiveAlert(
  pluginData: StaffAlertPluginData,
  alertId: number,
  alertMessageId: string | null,
): Promise<AutomodStaffAlert | typeof ALERT_POSTING | null> {
  const alert = await pluginData.state.staffAlerts.find(alertId);
  if (!alert || isAutomodStaffAlertExpired(alert)) return null;
  if (alert.message_id == null) {
    const postingCutoff = moment.utc().subtract(ALERT_POSTING_GRACE_MS, "ms").format(DBDateFormat);
    return alert.created_at <= postingCutoff ? null : ALERT_POSTING;
  }
  if (alertMessageId != null && alert.message_id !== alertMessageId) return null;
  return alert;
}

/** Explains why a conditional UPDATE on the alert matched no rows. */
async function getAlertUnavailableText(staffAlerts: GuildAutomodStaffAlerts, alertId: number): Promise<string> {
  const alert = await staffAlerts.find(alertId);
  if (!alert || isAutomodStaffAlertExpired(alert)) return EXPIRED_TEXT;
  if (alert.handled_at) return ALREADY_HANDLED_TEXT;
  if (isAutomodStaffAlertBanLockActive(alert)) return BAN_IN_PROGRESS_TEXT;
  return ALREADY_HANDLED_TEXT;
}

async function fetchInteractionActor(
  pluginData: StaffAlertPluginData,
  interaction: ButtonInteraction | ModalSubmitInteraction,
): Promise<GuildMember | null> {
  return pluginData.guild.members.fetch(interaction.user.id).catch(() => null);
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
  pluginData: StaffAlertPluginData,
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

/** Never throws or rejects: `getPlugin` throws synchronously once the plugin is unloaded. */
function logStaffAlertAction(
  pluginData: StaffAlertPluginData,
  alert: AutomodStaffAlert,
  modId: string,
  actionSummary: string,
): Promise<void> {
  return Promise.resolve()
    .then(() => {
      // The messages table is purged long before alerts expire, so logs use the snapshot stored with the alert.
      // Its content is wiped after 1 day (like the messages table), after which logs get an empty message body.
      const savedMessage = Object.assign(new SavedMessage(), alert.saved_message, {
        data: alert.message_data ?? {
          author: { username: "", discriminator: "" },
          content: "",
          timestamp: moment.utc(alert.saved_message.posted_at, DBDateFormat).valueOf(),
        },
      });
      return pluginData.getPlugin(LogsPlugin).logAutomodStaffAlertAction({
        modId,
        savedMessage,
        reason: alert.reason,
        actionSummary,
        ruleName: alert.rule_name,
      });
    })
    .catch(noop);
}

/**
 * Delete the alert message, or disable its buttons if it can't be deleted.
 * Returns `false` if neither worked (the alert message still looks unhandled).
 */
async function finishAlert(
  pluginData: StaffAlertPluginData,
  alert: AutomodStaffAlert,
  alertMessage: Message | null,
): Promise<boolean> {
  let message = alertMessage;
  if (!message && alert.message_id) {
    const channel = await pluginData.guild.channels.fetch(alert.channel_id).catch(() => null);
    if (channel?.isTextBased()) {
      message = await channel.messages.fetch(alert.message_id).catch(() => null);
    }
  }
  if (!message) return false;
  const deleted = await message
    .delete()
    .then(() => true)
    .catch(() => false);
  if (deleted) return true;
  return message
    .edit({ components: [createDisabledButtonRow(buildStaffAlertButtonRow(alert.id))] })
    .then(() => true)
    .catch(() => false);
}

async function handleDisregard(
  pluginData: StaffAlertPluginData,
  interaction: ButtonInteraction,
  alertId: number,
): Promise<void> {
  // Acknowledge before any DB/REST work: if the claim below committed after the 3s window, the alert would be
  // handled while the moderator sees "interaction failed". If acknowledging fails, nothing is claimed.
  try {
    await interaction.deferUpdate();
  } catch (err) {
    handleInteractionError("disregard deferUpdate", err);
    return;
  }
  // After deferUpdate, editReply would edit the alert message itself: refusals go in ephemeral follow-ups
  const followUp = (content: string) => followUpEphemeral(interaction, content, "disregard followUp");

  let alert: AutomodStaffAlert;
  try {
    const loaded = await loadActiveAlert(pluginData, alertId, interaction.message.id);
    if (loaded === ALERT_POSTING) {
      await followUp(ALERT_POSTING_TEXT);
      return;
    }
    if (!loaded) {
      await followUp(EXPIRED_TEXT);
      await disableMessageButtons(interaction.message);
      return;
    }
    alert = loaded;
    if (alert.handled_at) {
      await followUp(ALREADY_HANDLED_TEXT);
      return;
    }
    if (isAutomodStaffAlertBanLockActive(alert)) {
      await followUp(BAN_IN_PROGRESS_TEXT);
      return;
    }

    const actor = await fetchInteractionActor(pluginData, interaction);
    if (!actor) {
      await followUp("Couldn't resolve you as a member of this server.");
      return;
    }
    const canDisregard = await pluginData.getPlugin(ModActionsPlugin).hasBanPermission(actor, interaction.channelId);
    if (!canDisregard) {
      await followUp("You don't have permission to dismiss this alert.");
      return;
    }

    // Atomic claim: fails if another moderator handled the alert or a ban is running
    const staffAlerts = pluginData.state.staffAlerts;
    const claimed = await staffAlerts.tryMarkHandled(alert.id, interaction.user.id, "disregard", false);
    if (!claimed) {
      await followUp(await getAlertUnavailableText(staffAlerts, alert.id));
      return;
    }
  } catch (err) {
    handleInteractionError("disregard", err);
    await followUp("An error occurred while dismissing this alert.");
    return;
  }

  // Claimed: the alert message being deleted (or its buttons disabled) is the moderator's feedback
  await logStaffAlertAction(pluginData, alert, interaction.user.id, "Disregarded");
  const finished = await finishAlert(pluginData, alert, interaction.message).catch((err) => {
    logger.warn(`Automod staff alert: failed to finish alert ${alert.id}: ${err}`);
    return false;
  });
  if (!finished) {
    await followUp("Alert dismissed.");
  }
}

async function handleUserInfo(
  pluginData: StaffAlertPluginData,
  interaction: ButtonInteraction,
  alertId: number,
): Promise<void> {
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

  let alert: AutomodStaffAlert;
  try {
    const loaded = await loadActiveAlert(pluginData, alertId, interaction.message.id);
    if (loaded === ALERT_POSTING) {
      await editUserInfoReply(ALERT_POSTING_TEXT);
      return;
    }
    if (!loaded) {
      await editUserInfoReply(EXPIRED_TEXT);
      await disableMessageButtons(interaction.message);
      return;
    }
    alert = loaded;

    const actor = await fetchInteractionActor(pluginData, interaction);
    if (!actor) {
      await editUserInfoReply("Couldn't resolve you as a member of this server.");
      return;
    }
    const utilityData = getGuildPluginDataByName(pluginData, "utility");
    if (!utilityData) {
      await editUserInfoReply("The utility plugin isn't available on this server.");
      return;
    }
    if (!(await hasPermission(utilityData, "can_userinfo", { channel: interaction.channel, member: actor }))) {
      await editUserInfoReply("You don't have permission to view user info.");
      return;
    }
  } catch (err) {
    handleInteractionError("userinfo", err);
    await editUserInfoReply("Could not fetch user info.");
    return;
  }

  try {
    const utility = pluginData.getPlugin(UtilityPlugin);
    const payload = await utility.prepareUserInfoCasesPayload(alert.target_user_id as Snowflake, false);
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
}

async function handleCases(
  pluginData: StaffAlertPluginData,
  interaction: ButtonInteraction,
  alertId: number,
): Promise<void> {
  // Lookups below can exceed the 3s interaction window, so acknowledge first (showUserCasesCompact reuses it)
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } catch (err) {
    handleInteractionError("cases deferReply", err);
    return;
  }
  const editCasesReply = (content: string) =>
    interaction
      .editReply({ content })
      .then(noop)
      .catch((err) => handleInteractionError("cases editReply", err));

  try {
    const alert = await loadActiveAlert(pluginData, alertId, interaction.message.id);
    if (alert === ALERT_POSTING) {
      await editCasesReply(ALERT_POSTING_TEXT);
      return;
    }
    if (!alert) {
      await editCasesReply(EXPIRED_TEXT);
      await disableMessageButtons(interaction.message);
      return;
    }

    const actor = await fetchInteractionActor(pluginData, interaction);
    if (!actor) {
      await editCasesReply("Couldn't resolve you as a member of this server.");
      return;
    }
    const modActionsData = getGuildPluginDataByName(pluginData, "mod_actions");
    if (!modActionsData) {
      await editCasesReply("The mod_actions plugin isn't available on this server.");
      return;
    }
    if (!(await hasPermission(modActionsData, "can_view", { channel: interaction.channel, member: actor }))) {
      await editCasesReply("You don't have permission to view cases.");
      return;
    }

    const target =
      (await resolveMember(pluginData.client, pluginData.guild, alert.target_user_id)) ||
      (await resolveUser(pluginData.client, alert.target_user_id, "Automod:staffAlert:cases"));
    if (target instanceof UnknownUser) {
      await editCasesReply("User not found.");
      return;
    }

    await pluginData.getPlugin(ModActionsPlugin).showUserCasesCompact(interaction, target);
  } catch (err) {
    handleInteractionError("cases", err);
    await editCasesReply("Could not fetch cases.");
  }
}

async function handleBanClick(
  pluginData: StaffAlertPluginData,
  interaction: ButtonInteraction,
  alertId: number,
): Promise<void> {
  // Keep this path short (one SELECT + cache-first checks): the modal must be shown within the 3s interaction window
  const alert = await loadActiveAlert(pluginData, alertId, interaction.message.id);
  if (alert === ALERT_POSTING) {
    await replyEphemeral(interaction, ALERT_POSTING_TEXT, "alert posting reply");
    return;
  }
  if (!alert) {
    await replyExpired(interaction);
    return;
  }
  if (alert.handled_at) {
    await replyEphemeral(interaction, ALREADY_HANDLED_TEXT, "ban reply");
    return;
  }
  if (isAutomodStaffAlertBanLockActive(alert)) {
    await replyEphemeral(interaction, BAN_IN_PROGRESS_TEXT, "ban reply");
    return;
  }

  const banningMember = await fetchInteractionActor(pluginData, interaction);
  if (!banningMember) {
    await replyEphemeral(interaction, "Couldn't resolve you as a member of this server.", "ban reply");
    return;
  }
  const canBan = await pluginData.getPlugin(ModActionsPlugin).hasBanPermission(banningMember, interaction.channelId);
  if (!canBan) {
    await replyEphemeral(interaction, "You don't have permission to ban members here.", "ban reply");
    return;
  }
  const clickHierarchyRefusal = await getHierarchyRefusal(
    pluginData,
    banningMember,
    alert.target_user_id as Snowflake,
    false,
  );
  if (clickHierarchyRefusal) {
    await replyEphemeral(interaction, clickHierarchyRefusal, "ban reply");
    return;
  }

  const modal = new ModalBuilder().setCustomId(buildStaffAlertCustomId("banmodal", alert.id)).setTitle("Ban User");
  const reasonInput = new TextInputBuilder()
    .setCustomId("reason")
    .setLabel("Ban Reason (Optional)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(500);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(reasonInput));

  await interaction.showModal(modal).catch((err) => handleInteractionError("ban showModal", err));
}

async function handleBanModalSubmit(
  pluginData: StaffAlertPluginData,
  interaction: ModalSubmitInteraction,
  alertId: number,
): Promise<void> {
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } catch (err) {
    handleInteractionError("ban modal deferReply", err);
    return;
  }
  const editModalReply = (content: string, components: ActionRowBuilder<MessageActionRowComponentBuilder>[] = []) =>
    interaction
      .editReply({ content, components })
      .then(noop)
      .catch((err) => handleInteractionError("ban modal editReply", err));

  let alert: AutomodStaffAlert;
  let targetUserId: Snowflake;
  let banReason: string | undefined;
  let targetUsername: string;
  try {
    const loaded = await loadActiveAlert(pluginData, alertId, interaction.message?.id ?? null);
    if (loaded === ALERT_POSTING) {
      await editModalReply(ALERT_POSTING_TEXT);
      return;
    }
    if (!loaded) {
      await editModalReply(EXPIRED_TEXT);
      return;
    }
    alert = loaded;
    if (alert.handled_at) {
      await editModalReply(ALREADY_HANDLED_TEXT);
      return;
    }

    const submitter = await fetchInteractionActor(pluginData, interaction);
    if (!submitter) {
      await editModalReply("Couldn't resolve you as a member of this server.");
      return;
    }
    const channelId = (interaction.channelId ?? alert.channel_id) as Snowflake;
    if (!(await pluginData.getPlugin(ModActionsPlugin).hasBanPermission(submitter, channelId))) {
      await editModalReply("You don't have permission to ban members here.");
      return;
    }
    targetUserId = alert.target_user_id as Snowflake;
    const submitHierarchyRefusal = await getHierarchyRefusal(pluginData, submitter, targetUserId, true);
    if (submitHierarchyRefusal) {
      await editModalReply(submitHierarchyRefusal);
      return;
    }

    banReason = interaction.fields.getTextInputValue("reason").trim() || undefined;
    const targetUser = await resolveUser(pluginData.client, targetUserId, "Automod:staffAlert:ban");
    targetUsername = renderUsername(targetUser);
  } catch (err) {
    handleInteractionError("ban modal", err);
    await editModalReply("An error occurred; the ban was not applied. Please try again.");
    return;
  }
  const reasonDisplay = banReason ? `**Reason:** ${banReason}` : "*No reason provided*";

  // Unloading: don't add an entry + timer that nothing would clean up (afterUnload also clears pending bans,
  // for entries added after beforeUnload but before Vety marks the plugin unloaded)
  if (!pluginData.loaded) {
    await editModalReply("Automod is reloading; please click **Ban** on the alert again in a moment.");
    return;
  }

  // The reason stays in memory, keyed by a random nonce in the confirm buttons' custom ids
  const pendingBans = pluginData.state.staffAlertPendingBans;
  const nonce = randomBytes(8).toString("hex");
  const confirmRow = buildStaffAlertConfirmRow(alert.id, nonce);
  const timeout = setTimeout(() => {
    if (pendingBans.get(nonce)?.timeout !== timeout) return;
    pendingBans.delete(nonce);
    interaction
      .editReply({ components: [createDisabledButtonRow(confirmRow)] })
      .catch((err) => handleInteractionError("ban confirm timeout", err));
  }, CONFIRM_TIMEOUT_MS);
  pendingBans.set(nonce, { alertId: alert.id, userId: interaction.user.id, reason: banReason, timeout });

  try {
    await interaction.editReply({
      content: `Ban **${targetUsername}** (\`${targetUserId}\`)?\n${reasonDisplay}`,
      components: [confirmRow],
    });
  } catch (err) {
    clearTimeout(timeout);
    pendingBans.delete(nonce);
    handleInteractionError("ban confirm prompt", err);
  }
}

async function handleBanCancel(
  pluginData: StaffAlertPluginData,
  interaction: ButtonInteraction,
  alertId: number,
  nonce: string,
): Promise<void> {
  const pendingBans = pluginData.state.staffAlertPendingBans;
  const pending = pendingBans.get(nonce);
  if (pending && pending.alertId === alertId && pending.userId === interaction.user.id) {
    clearTimeout(pending.timeout);
    pendingBans.delete(nonce);
  }
  await interaction
    .update({ components: [createDisabledButtonRow(buildStaffAlertConfirmRow(alertId, nonce))] })
    .catch((err) => handleInteractionError("ban cancel", err));
}

async function handleBanConfirm(
  pluginData: StaffAlertPluginData,
  interaction: ButtonInteraction,
  alertId: number,
  nonce: string,
): Promise<void> {
  const pendingBans = pluginData.state.staffAlertPendingBans;
  const pending = pendingBans.get(nonce);
  if (!pending || pending.alertId !== alertId) {
    // Timed out, already used, or lost in a restart / plugin reload
    await replyExpired(interaction, CONFIRM_EXPIRED_TEXT);
    return;
  }
  if (pending.userId !== interaction.user.id) {
    await replyEphemeral(interaction, "This confirmation isn't for you.", "ban confirm reply");
    return;
  }
  // One-shot: a second click can't reuse the confirmation
  clearTimeout(pending.timeout);
  pendingBans.delete(nonce);

  await interaction.deferUpdate().catch((err) => handleInteractionError("ban confirm deferUpdate", err));
  const editConfirmReply = (content: string) =>
    interaction
      .editReply({ content, components: [] })
      .then(noop)
      .catch((err) => handleInteractionError("ban confirm editReply", err));

  const staffAlerts = pluginData.state.staffAlerts;
  let alert: AutomodStaffAlert;
  let lockValue: string;
  try {
    const loaded = await loadActiveAlert(pluginData, alertId, null);
    if (loaded === ALERT_POSTING) {
      await editConfirmReply(ALERT_POSTING_TEXT);
      return;
    }
    if (!loaded) {
      await editConfirmReply(EXPIRED_TEXT);
      return;
    }
    alert = loaded;
    if (alert.handled_at) {
      await editConfirmReply(ALREADY_HANDLED_TEXT);
      return;
    }

    // Atomic lock: only one ban per alert at a time, across moderators and restarts
    const claimedLock = await staffAlerts.tryClaimBanLock(alert.id);
    if (!claimedLock) {
      await editConfirmReply(await getAlertUnavailableText(staffAlerts, alert.id));
      return;
    }
    lockValue = claimedLock;
  } catch (err) {
    handleInteractionError("ban confirm", err);
    await editConfirmReply("An error occurred; the ban was not applied. Please try again.");
    return;
  }

  const targetUserId = alert.target_user_id as Snowflake;
  // Once the ban went through, later failures must not be reported as a failed ban
  let banApplied = false;
  try {
    const modActions = pluginData.getPlugin(ModActionsPlugin);
    const confirmer = await fetchInteractionActor(pluginData, interaction);
    if (!confirmer || !(await modActions.hasBanPermission(confirmer, interaction.channelId))) {
      await editConfirmReply("You don't have permission to ban members here anymore.");
      return;
    }
    const confirmHierarchyRefusal = await getHierarchyRefusal(pluginData, confirmer, targetUserId, true);
    if (confirmHierarchyRefusal) {
      await editConfirmReply(confirmHierarchyRefusal);
      return;
    }

    const targetUser = await resolveUser(pluginData.client, targetUserId, "Automod:staffAlert:ban");
    const targetUsername = renderUsername(targetUser);

    const alreadyBanned = await isAlreadyBanned(pluginData.guild, targetUserId);
    if (alreadyBanned === null) {
      await editConfirmReply("Couldn't check whether the user is already banned; ban was not applied.");
      return;
    }
    if (alreadyBanned) {
      await editConfirmReply(`**${targetUsername}** is already banned.`);
      return;
    }

    // Expand {{snippet}} placeholders like the mod menu ban action does (no-op without CaseSnippets)
    const expandedBanReason = pending.reason
      ? await resolveCaseSnippets(pluginData.guild.id, pending.reason)
      : undefined;
    const result = await modActions.banUserId(targetUserId, expandedBanReason, expandedBanReason, {
      caseArgs: { modId: interaction.user.id },
    });

    if (result.status === "failed") {
      await editConfirmReply(`Failed to ban: ${result.error}`);
      return;
    }
    banApplied = true;

    await staffAlerts
      .tryMarkHandled(alert.id, interaction.user.id, "ban", true)
      .catch((err) => logger.warn(`Automod staff alert: failed to mark alert ${alert.id} as handled: ${err}`));

    const notifyText = result.notifyResult.text ? ` (${result.notifyResult.text})` : "";
    await editConfirmReply(`Banned **${targetUsername}** (Case #${result.case.case_number})${notifyText}`);

    await logStaffAlertAction(
      pluginData,
      alert,
      interaction.user.id,
      `Ban from alert (case #${result.case.case_number})`,
    );

    await finishAlert(pluginData, alert, null);
  } catch (err) {
    if (banApplied) {
      logger.warn(`Automod staff alert: post-ban cleanup for ${targetUserId} (alert ${alert.id}) failed: ${err}`);
    } else {
      logger.warn(`Automod staff alert: ban of ${targetUserId} failed: ${err}`);
      await editConfirmReply("An error occurred while banning.");
    }
  } finally {
    await staffAlerts
      .releaseBanLock(alert.id, lockValue)
      .catch((err) => logger.warn(`Automod staff alert: failed to release ban lock for alert ${alert.id}: ${err}`));
  }
}

/**
 * Persistent handler for staff alert components (registered as an `interactionCreate` listener).
 * Every click/submit re-reads the alert from the DB and re-checks permissions from live config;
 * the custom_id only carries the alert row id.
 */
export async function handleStaffAlertInteraction(
  pluginData: StaffAlertPluginData,
  interaction: Interaction,
): Promise<void> {
  if (!interaction.isButton() && !interaction.isModalSubmit()) return;
  const { customId } = interaction;

  const isLegacy = isLegacyStaffAlertCustomId(customId);
  const parsed = parseStaffAlertCustomId(customId);
  if (!isLegacy && parsed.kind === "other") return;
  if (!interaction.inGuild() || interaction.guildId !== pluginData.guild.id) return;

  try {
    // Alerts from the old collector-based version (or unusable ids) can't be acted on anymore
    if (isLegacy || parsed.kind !== "valid") {
      await replyExpired(interaction);
      return;
    }

    const { a: action, id: alertId, n: nonce } = parsed.data;

    if (interaction.isModalSubmit()) {
      if (action === "banmodal") {
        await handleBanModalSubmit(pluginData, interaction, alertId);
      } else {
        await replyExpired(interaction);
      }
      return;
    }

    switch (action) {
      case "disregard":
        await handleDisregard(pluginData, interaction, alertId);
        return;
      case "userinfo":
        await handleUserInfo(pluginData, interaction, alertId);
        return;
      case "cases":
        await handleCases(pluginData, interaction, alertId);
        return;
      case "ban":
        await handleBanClick(pluginData, interaction, alertId);
        return;
      case "confirm":
      case "cancel":
        if (!nonce) {
          await replyExpired(interaction, CONFIRM_EXPIRED_TEXT);
          return;
        }
        if (action === "confirm") {
          await handleBanConfirm(pluginData, interaction, alertId, nonce);
        } else {
          await handleBanCancel(pluginData, interaction, alertId, nonce);
        }
        return;
      default:
        await replyExpired(interaction);
    }
  } catch (err) {
    handleInteractionError(`interaction ${customId}`, err);
    await sendGenericErrorResponse(interaction);
  }
}
