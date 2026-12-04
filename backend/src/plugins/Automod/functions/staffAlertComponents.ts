import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  Message,
  MessageActionRowComponentBuilder,
} from "discord.js";
import { z } from "zod";
import { createDisabledButtonRow } from "../../../utils.js";
import { buildCustomId } from "../../../utils/buildCustomId.js";
import { parseCustomId } from "../../../utils/parseCustomId.js";

/**
 * custom_id namespace for staff alert components. Format (via buildCustomId):
 * `automodStaffAlert:<timestamp>:{"a":"<action>","id":<alert db id>[,"n":"<confirm nonce>"]}`.
 * Only the alert row id (and a lookup nonce) is encoded; everything trust-relevant is loaded from the DB / live config.
 */
export const STAFF_ALERT_CUSTOM_ID_NAMESPACE = "automodStaffAlert";

/** Prefixes used by the old, collector-based staff alerts (before alerts were persisted). */
const LEGACY_CUSTOM_ID_PREFIXES = ["automod_staff_alert:", "automod_staff_ban_modal:", "automod_staff_ban_confirm:"];

export const STAFF_ALERT_ACTIONS = [
  // Buttons on the alert message
  "ban",
  "disregard",
  "userinfo",
  "cases",
  // Ban reason modal
  "banmodal",
  // Buttons on the ephemeral ban confirmation
  "confirm",
  "cancel",
] as const;
export type StaffAlertAction = (typeof STAFF_ALERT_ACTIONS)[number];

const zStaffAlertCustomIdData = z.strictObject({
  a: z.enum(STAFF_ALERT_ACTIONS),
  id: z.number().int().positive(),
  n: z
    .string()
    .regex(/^[0-9a-f]{1,32}$/)
    .optional(),
});
export type StaffAlertCustomIdData = z.infer<typeof zStaffAlertCustomIdData>;

export function buildStaffAlertCustomId(action: StaffAlertAction, alertId: number, nonce?: string): string {
  return buildCustomId(
    STAFF_ALERT_CUSTOM_ID_NAMESPACE,
    nonce ? { a: action, id: alertId, n: nonce } : { a: action, id: alertId },
  );
}

export function isLegacyStaffAlertCustomId(customId: string): boolean {
  return LEGACY_CUSTOM_ID_PREFIXES.some((prefix) => customId.startsWith(prefix));
}

export type ParsedStaffAlertCustomId =
  /** Not a staff alert component */
  | { kind: "other" }
  /** Our namespace but unusable data */
  | { kind: "invalid" }
  | { kind: "valid"; data: StaffAlertCustomIdData };

export function parseStaffAlertCustomId(customId: string): ParsedStaffAlertCustomId {
  if (!customId.startsWith(`${STAFF_ALERT_CUSTOM_ID_NAMESPACE}:`)) return { kind: "other" };
  const { namespace, data } = parseCustomId(customId);
  if (namespace !== STAFF_ALERT_CUSTOM_ID_NAMESPACE) return { kind: "invalid" };
  const result = zStaffAlertCustomIdData.safeParse(data);
  return result.success ? { kind: "valid", data: result.data } : { kind: "invalid" };
}

export function buildStaffAlertButtonRow(alertId: number): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildStaffAlertCustomId("ban", alertId))
      .setLabel("Ban")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(buildStaffAlertCustomId("disregard", alertId))
      .setLabel("Disregard")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(buildStaffAlertCustomId("userinfo", alertId))
      .setLabel("User Info")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildStaffAlertCustomId("cases", alertId))
      .setLabel("Cases")
      .setStyle(ButtonStyle.Secondary),
  );
}

export function buildStaffAlertConfirmRow(
  alertId: number,
  nonce: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildStaffAlertCustomId("confirm", alertId, nonce))
      .setLabel("Ban")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(buildStaffAlertCustomId("cancel", alertId, nonce))
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
}

/** Disabled copies of every button row on a message (used for expired / legacy alerts). */
export function getDisabledButtonRows(message: Message): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  for (const component of message.components) {
    if (component.type !== ComponentType.ActionRow) continue;
    rows.push(createDisabledButtonRow(ActionRowBuilder.from<MessageActionRowComponentBuilder>(component)));
  }
  return rows;
}
