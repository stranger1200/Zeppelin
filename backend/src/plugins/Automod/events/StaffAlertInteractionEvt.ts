import { guildPluginEventListener } from "vety";
import { handleStaffAlertInteraction } from "../functions/handleStaffAlertInteraction.js";
import { AutomodPluginType } from "../types.js";

/**
 * Single persistent handler for every `staff_alert` component: alert buttons, the ban reason modal and the ban
 * confirmation buttons. Routed by custom_id, so alerts keep working after a restart.
 */
export const StaffAlertInteractionEvt = guildPluginEventListener<AutomodPluginType>()({
  event: "interactionCreate",
  async listener({ pluginData, args }) {
    await handleStaffAlertInteraction(pluginData, args.interaction);
  },
});
