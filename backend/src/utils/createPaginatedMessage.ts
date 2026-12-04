import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  Message,
  MessageActionRowComponentBuilder,
  MessageComponentInteraction,
} from "discord.js";
import { v4 as uuidv4 } from "uuid";
import { logger } from "../logger.js";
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

  /** Page the user is navigating towards (updated synchronously on click, so rapid clicks accumulate) */
  let page = 1;
  /** Page actually shown in the message */
  let displayedPage = 1;
  /** Bumped on every page-changing click; only the step for the latest click loads and edits */
  let pageLoadId = 0;
  let currentRow: ActionRowBuilder<MessageActionRowComponentBuilder> | null = totalPages > 1 ? buildRow(1) : null;
  /**
   * Page loads and message edits run one at a time, in click order. While a step runs nothing else touches the
   * message, so `displayedPage` is never stale when a failed load/edit rolls `page` back to it.
   */
  let chain: Promise<void> = Promise.resolve();
  const enqueue = (fn: () => Promise<void>) => {
    chain = chain.then(fn).catch((err) => {
      logger.warn("createPaginatedMessage: error handling button click:", err);
    });
    return chain;
  };
  /** Most recent click we acknowledged with deferUpdate(); its token can edit the paginated message (even ephemeral) */
  let lastAckedClick: MessageComponentInteraction | null = null;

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
    try {
      if (fullOpts.limitToUserId && interaction.user.id !== fullOpts.limitToUserId) {
        await interaction.reply({ content: "You cannot use these buttons.", ephemeral: true }).catch(noop);
        return;
      }

      // Acknowledge every click right away (3s deadline), including ones that end up superseded or no-ops
      const acked = await interaction.deferUpdate().then(
        () => true,
        () => false,
      );
      if (acked) {
        lastAckedClick = interaction;
      }

      const delta = interaction.customId.endsWith(":prev") ? -1 : 1;
      const newPage = Math.max(1, Math.min(totalPages, page + delta));
      if (newPage === page) {
        return;
      }

      page = newPage;
      const thisLoad = ++pageLoadId;

      await enqueue(async () => {
        // A newer click superseded this one; its own step loads the (accumulated) target page
        if (thisLoad !== pageLoadId) {
          return;
        }

        const targetPage = page;
        let pageOpts: ContextResponseOptions;
        try {
          pageOpts = await loadPageFn(targetPage);
        } catch (err) {
          logger.warn(`createPaginatedMessage: failed to load page ${targetPage}:`, err);
          if (thisLoad === pageLoadId) {
            page = displayedPage;
          }
          return;
        }

        if (thisLoad !== pageLoadId) {
          return;
        }

        const row = buildRow(targetPage);
        const payload = { ...stripSendMeta(pageOpts), components: [row] };
        const edited = acked
          ? await interaction.editReply(payload).then(
              () => true,
              () => false,
            )
          : await message.edit(payload).then(
              () => true,
              () => false,
            );
        if (edited) {
          currentRow = row;
          displayedPage = targetPage;
        } else if (thisLoad === pageLoadId) {
          page = displayedPage;
        }
      });
    } catch (err) {
      logger.warn("createPaginatedMessage: error handling button click:", err);
    }
  });

  collector.on("end", async () => {
    // Let any in-flight page edit land first, so it can't re-enable the buttons after we disable them
    await chain;
    if (!currentRow) return;
    const payload = { components: [createDisabledButtonRow(currentRow)] };

    // Ephemeral messages can only be edited through an interaction token; message.edit() fails on them.
    // Prefer the latest acknowledged click (freshest token), then the original interaction, then a plain edit.
    if (lastAckedClick) {
      const ok = await lastAckedClick.editReply(payload).then(
        () => true,
        () => false,
      );
      if (ok) return;
    }

    if (isContextInteraction(context)) {
      const ok = await context.editReply({ ...payload, message: message.id }).then(
        () => true,
        () => false,
      );
      if (ok) return;
    }

    await message.edit(payload).catch(noop);
  });

  return message;
}
