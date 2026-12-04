import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { summariseMessageLikeData } from "../../../utils.js";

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
    const question = poll.question?.text ?? "?";
    const answers = (poll.answers ?? []).map((a, i) => `  ${i + 1}. ${a.text ?? ""}`).join("\n");
    return `Poll:\n**Question:** ${question}\n**Answers:**\n${answers || "  (none)"}\n`;
  }

  return summariseMessageLikeData(msg.data);
}
