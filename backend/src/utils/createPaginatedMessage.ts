import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  Message,
  MessageActionRowComponentBuilder,
} from "discord.js";
import { v4 as uuidv4 } from "uuid";
import {
  ContextResponseOptions,
  fetchContextChannel,
  GenericCommandSource,
  isContextInteraction,
  sendContextResponse,
} from "../pluginUtils.js";
import { MINUTES, createDisabledButtonRow, noop } from "../utils.js";
import { Awaitable } from "./typeUtils.js";

export type LoadPageFn = (page: number) => Awaitable<ContextResponseOptions>;

export interface PaginateMessageOpts {
  timeout: number;
  limitToUserId: string | null;
  /** When using an interaction context, match slash defer / reply visibility */
  ephemeral?: boolean;
}

const defaultOpts: PaginateMessageOpts = {
  timeout: 5 * MINUTES,
  limitToUserId: null,
  ephemeral: false,
};

function stripSendMeta(opts: ContextResponseOptions): Omit<ContextResponseOptions, "fetchReply" | "ephemeral"> {
  const {
    fetchReply: _fr,
    ephemeral: _e,
    ...rest
  } = opts as ContextResponseOptions & {
    fetchReply?: boolean;
    ephemeral?: boolean;
  };
  return rest;
}

export async function createPaginatedMessage(
  _client: Client,
  context: GenericCommandSource,
  totalPages: number,
  loadPageFn: LoadPageFn,
  opts: Partial<PaginateMessageOpts> = {},
): Promise<Message> {
  const fullOpts = { ...defaultOpts, ...opts } as PaginateMessageOpts;
  const ephemeral = fullOpts.ephemeral ?? false;
  const sessionId = uuidv4();

  const buildRow = (page: number) =>
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`paginate:${sessionId}:prev`)
        .setLabel("Previous")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(`paginate:${sessionId}:next`)
        .setLabel("Next")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages),
    );

  let page = 1;
  let pageLoadId = 0;
  let currentRow: ActionRowBuilder<MessageActionRowComponentBuilder> | null = totalPages > 1 ? buildRow(1) : null;

  const firstPage = await loadPageFn(1);
  const firstPayload = {
    ...stripSendMeta(firstPage),
    ...(currentRow ? { components: [currentRow] } : {}),
  };

  let message: Message;
  if (isContextInteraction(context)) {
    message = await sendContextResponse(context, firstPayload, ephemeral);
  } else {
    const channel = await fetchContextChannel(context);
    if (!channel.isSendable()) {
      throw new Error("Context channel is not sendable");
    }
    message = await channel.send(firstPayload);
  }

  if (totalPages <= 1 || !currentRow) {
    return message;
  }

  const collector = message.createMessageComponentCollector({
    idle: fullOpts.timeout,
    filter: (i) => i.customId.startsWith(`paginate:${sessionId}:`),
  });

  collector.on("collect", async (interaction) => {
    if (fullOpts.limitToUserId && interaction.user.id !== fullOpts.limitToUserId) {
      await interaction.reply({ content: "You cannot use these buttons.", ephemeral: true }).catch(noop);
      return;
    }

    const delta = interaction.customId.endsWith(":prev") ? -1 : 1;
    const newPage = Math.max(1, Math.min(totalPages, page + delta));
    if (newPage === page) {
      await interaction.deferUpdate().catch(noop);
      return;
    }

    page = newPage;
    const thisLoad = ++pageLoadId;
    const pageOpts = await loadPageFn(page);
    if (thisLoad !== pageLoadId) {
      return;
    }

    currentRow = buildRow(page);
    await interaction
      .update({
        ...stripSendMeta(pageOpts),
        components: [currentRow],
      })
      .catch(noop);
  });

  collector.on("end", () => {
    if (currentRow) {
      message.edit({ components: [createDisabledButtonRow(currentRow)] }).catch(noop);
    }
  });

  return message;
}
