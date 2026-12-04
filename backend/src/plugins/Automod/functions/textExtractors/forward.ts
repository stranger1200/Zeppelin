import { SavedMessage } from "../../../../data/entities/SavedMessage.js";
import { buildSavedMessageContentSources } from "../../../../utils/savedMessageContentSources.js";
import { ExtractContext, TextExtractor } from "./types.js";

export const forwardExtractor: TextExtractor = {
  key: "match_forwards",
  type: "forward",
  extract(msg: SavedMessage, _context: ExtractContext) {
    if (!msg.data.message_snapshots?.length) return null;
    const texts = buildSavedMessageContentSources(msg)
      .filter((s) => s.source === "forward")
      .map((s) => s.text);
    return texts.length ? texts : null;
  },
};
