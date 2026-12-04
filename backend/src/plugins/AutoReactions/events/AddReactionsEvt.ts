import { ChannelType, GuildTextBasedChannel, PermissionsBitField } from "discord.js";
import { AutoReaction } from "../../../data/entities/AutoReaction.js";
import { isDiscordAPIError, isDiscordJsTypeError } from "../../../utils.js";
import { getMissingChannelPermissions } from "../../../utils/getMissingChannelPermissions.js";
import { missingPermissionError } from "../../../utils/missingPermissionError.js";
import { readChannelPermissions } from "../../../utils/readChannelPermissions.js";
import { LogsPlugin } from "../../Logs/LogsPlugin.js";
import { autoReactionsEvt } from "../types.js";

const p = PermissionsBitField.Flags;
const MAX_CACHE_SIZE = 1000;

export const AddReactionsEvt = autoReactionsEvt({
  event: "messageCreate",
  allowBots: true,
  allowSelf: true,

  async listener({ pluginData, args: { message } }) {
    const channel = (await message.guild?.channels.fetch(message.channelId)) as
      | GuildTextBasedChannel
      | null
      | undefined;
    if (!channel) {
      return;
    }

    let autoReaction: AutoReaction | null = null;
    let isFromThreadConfig = false;
    const lock = await pluginData.locks.acquire(`auto-reactions-${channel.id}`);
    try {
      if (pluginData.state.cache.has(channel.id)) {
        const cached = pluginData.state.cache.get(channel.id);
        autoReaction = cached?.autoReaction ?? null;
        isFromThreadConfig = cached?.isFromThreadConfig ?? false;
      } else {
        autoReaction = (await pluginData.state.autoReactions.getForChannel(channel.id)) ?? null;
        if (autoReaction) {
          isFromThreadConfig = true;
        } else if (channel.isThread() && channel.parentId) {
          autoReaction = (await pluginData.state.autoReactions.getForChannel(channel.parentId)) ?? null;
        }
        if (pluginData.state.cache.size >= MAX_CACHE_SIZE) {
          // Evict the oldest entry (Maps iterate in insertion order)
          pluginData.state.cache.delete(pluginData.state.cache.keys().next().value!);
        }
        pluginData.state.cache.set(channel.id, { autoReaction, isFromThreadConfig });
      }
    } finally {
      lock.unlock();
    }

    if (!autoReaction) {
      return;
    }

    // Forum threads: only react to the starter post (whose ID equals the thread ID) when inherited from the forum;
    // thread-specific config reacts to all messages
    if (
      !isFromThreadConfig &&
      channel.isThread() &&
      channel.parent?.type === ChannelType.GuildForum &&
      message.id !== channel.id
    ) {
      return;
    }

    const me = pluginData.guild.members.cache.get(pluginData.client.user!.id)!;
    if (me) {
      const missingPermissions = getMissingChannelPermissions(me, channel, readChannelPermissions | p.AddReactions);
      if (missingPermissions) {
        const logs = pluginData.getPlugin(LogsPlugin);
        logs.logBotAlert({
          body: `Cannot apply auto-reactions in <#${channel.id}>. ${missingPermissionError(missingPermissions)}`,
        });
        return;
      }
    }

    for (const reaction of autoReaction.reactions) {
      try {
        await message.react(reaction);
      } catch (e) {
        if (isDiscordJsTypeError(e)) {
          const logs = pluginData.getPlugin(LogsPlugin);
          logs.logBotAlert({
            body: `Could not apply auto-reactions in <#${channel.id}> for message \`${message.id}\`: ${e.message}.`,
          });
        } else if (isDiscordAPIError(e)) {
          const logs = pluginData.getPlugin(LogsPlugin);
          if (e.code === 10008) {
            logs.logBotAlert({
              body: `Could not apply auto-reactions in <#${channel.id}> for message \`${message.id}\`. Make sure nothing is deleting the message before the reactions are applied.`,
            });
          } else {
            logs.logBotAlert({
              body: `Could not apply auto-reactions in <#${channel.id}> for message \`${message.id}\`. Error code ${e.code}.`,
            });
          }

          break;
        } else {
          throw e;
        }
      }
    }
  },
});
