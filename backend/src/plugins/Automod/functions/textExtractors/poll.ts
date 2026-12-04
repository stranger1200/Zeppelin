import { SavedMessage } from "../../../../data/entities/SavedMessage.js";
import { buildSavedMessageContentSources } from "../../../../utils/savedMessageContentSources.js";
import { ExtractContext, TextExtractor } from "./types.js";

export const pollExtractor: TextExtractor = {
  key: "match_polls",
  type: "poll",
  extract(msg: SavedMessage, _context: ExtractContext) {
    if (!msg.data.poll) return null;
    const texts = buildSavedMessageContentSources(msg)
      .filter((s) => s.source === "poll")
      .map((s) => s.text);
    return texts.length ? texts : null;
  },
};
