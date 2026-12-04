import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { pollSummaryForLog, summariseMessageLikeData } from "../../../utils.js";

/** Body for AUTOMOD_FORWARD / AUTOMOD_POLL (snapshot or poll content, not wrapper-only). */
export function buildAutomodRichLogMessageText(msg: SavedMessage, source: "forward" | "poll"): string {
  if (source === "forward") {
    const snapshot = msg.data.message_snapshots?.[0]?.message;
    if (snapshot) {
      return summariseMessageLikeData(
        snapshot as { content?: string | null; embeds?: unknown[]; attachments?: Array<{ url?: string }> },
      );
    }
    return summariseMessageLikeData(msg.data);
  }

  const snap = msg.data.message_snapshots?.[0]?.message as
    | { poll?: { question?: { text?: string }; answers?: Array<{ text?: string }> } }
    | undefined;
  const poll = msg.data.poll ?? snap?.poll;
  if (poll) {
    // User-written poll text sits outside code blocks: escape markdown, deactivate mentions and break URLs
    return pollSummaryForLog(poll);
  }

  return summariseMessageLikeData(msg.data);
}
