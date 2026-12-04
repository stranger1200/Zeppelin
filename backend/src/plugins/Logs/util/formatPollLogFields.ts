import { SavedMessage } from "../../../data/entities/SavedMessage.js";
import { breakDiscordInviteHostsInLogText, sanitizePollText } from "../../../utils.js";

export interface PollLogFormatConfig {
  poll_answer_separator?: string | null;
  poll_answer_format?: string | null;
  poll_answer_prefix?: string | null;
}

/**
 * Poll question and formatted answers using the same poll_answer_* log options as message deletes.
 * Poll text is sanitized (mentions, backticks) since formats usually wrap it in inline code, and its URLs are made
 * non-clickable (see `sanitizePollText`). URLs in the admin-configured format/prefix are only invite-broken.
 */
export function getPollLogFieldsFromSavedMessage(
  message: SavedMessage,
  config: PollLogFormatConfig,
): { pollQuestion: string; pollAnswers: string } {
  const snapshot = message.data.message_snapshots?.[0]?.message as
    | { poll?: { question?: { text?: string }; answers?: Array<{ text?: string }> } }
    | undefined;
  const poll = message.data.poll ?? snapshot?.poll;
  const pollQuestion = sanitizePollText(poll?.question?.text ?? "");
  const pollAnswerSeparator = config.poll_answer_separator ?? "\n";
  const pollAnswerFormat = config.poll_answer_format ?? "Answer {n}: `{text}`";
  const pollAnswerPrefix = config.poll_answer_prefix ?? "\n";

  const pollAnswersArr = Array.from(poll?.answers ?? [], (a) => a?.text ?? "").filter((t) => t !== "");
  const pollAnswersJoined = pollAnswersArr
    .map((text, i) =>
      pollAnswerFormat.replace(/\{n\}/g, String(i + 1)).replace(/\{text\}/g, () => sanitizePollText(text)),
    )
    .join(pollAnswerSeparator);
  const pollAnswers = pollAnswersArr.length ? pollAnswerPrefix + pollAnswersJoined : "";

  return {
    pollQuestion: breakDiscordInviteHostsInLogText(pollQuestion),
    pollAnswers: breakDiscordInviteHostsInLogText(pollAnswers),
  };
}
