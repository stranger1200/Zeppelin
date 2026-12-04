import type { TextExtractor } from "./types.js";
import { customStatusExtractor } from "./customStatus.js";
import { embedExtractor } from "./embed.js";
import { forwardExtractor } from "./forward.js";
import { messageContentExtractor } from "./messageContent.js";
import { nicknameExtractor } from "./nickname.js";
import { pollExtractor } from "./poll.js";
import { usernameExtractor } from "./username.js";
import { visibleNameExtractor } from "./visibleName.js";

export * from "./types.js";

/** Registry of text extractors; add entries here for new sources without changing the core matcher. */
export const TEXT_EXTRACTORS: TextExtractor[] = [
  messageContentExtractor,
  embedExtractor,
  forwardExtractor,
  pollExtractor,
  visibleNameExtractor,
  usernameExtractor,
  nicknameExtractor,
  customStatusExtractor,
];
