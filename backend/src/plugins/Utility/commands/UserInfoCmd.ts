import { commandTypeHelpers as ct } from "../../../commandTypes.js";
import { attachUserInfoCasesButtonCollector, prepareUserInfoCasesPayload } from "../functions/userInfoCasesButton.js";
import { utilityCmd } from "../types.js";

export const UserInfoCmd = utilityCmd({
  trigger: ["user", "userinfo", "whois"],
  description: "Show information about a user",
  usage: "!user 106391128718245888",
  permission: "can_userinfo",

  signature: {
    user: ct.resolvedUserLoose({ required: false }),

    compact: ct.switchOption({ def: false, shortcut: "c" }),
  },

  async run({ message, args, pluginData }) {
    const userId = args.user?.id || message.author.id;
    const payload = await prepareUserInfoCasesPayload(pluginData, userId, args.compact);
    if (!payload) {
      void pluginData.state.common.sendErrorMessage(message, "User not found");
      return;
    }

    const sent = await message.channel.send({ embeds: payload.embeds, components: payload.components });
    if (payload.sessionId && payload.buttonRow) {
      attachUserInfoCasesButtonCollector(
        pluginData,
        sent,
        payload.sessionId,
        payload.targetUserId,
        message.author.id,
        payload.buttonRow,
      );
    }
  },
});
