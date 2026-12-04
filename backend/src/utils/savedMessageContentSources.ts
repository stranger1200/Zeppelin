import { ISavedMessageEmbedData, SavedMessage } from "../data/entities/SavedMessage.js";

type ManipulatedEmbedData = Partial<ISavedMessageEmbedData>;

/** Source kind for Censor; Automod uses parallel forward/poll extractors. */
export type SavedMessageContentSourceKind = "message" | "forward" | "poll";

export interface SavedMessageContentSource {
  text: string;
  source: SavedMessageContentSourceKind;
  label: string;
}

/** Main body, forward snapshots, and poll question/options as separate text blobs. */
export function buildSavedMessageContentSources(savedMessage: SavedMessage): SavedMessageContentSource[] {
  const sources: SavedMessageContentSource[] = [];

  let mainContent = savedMessage.data.content || "";
  if (savedMessage.data.attachments) mainContent += " " + JSON.stringify(savedMessage.data.attachments);
  if (savedMessage.data.embeds) {
    const embeds = (savedMessage.data.embeds as ManipulatedEmbedData[]).map((e) => structuredClone(e));
    for (const embed of embeds) {
      if (embed.type === "video") delete embed.description;
    }
    mainContent += " " + JSON.stringify(embeds);
  }
  sources.push({ text: mainContent, source: "message", label: "message" });

  if (savedMessage.data.message_snapshots?.length) {
    for (const snap of savedMessage.data.message_snapshots) {
      let snapText = "";
      const m = snap.message;
      if (m?.content) snapText += " " + m.content;
      if (m?.embeds?.length) snapText += " " + JSON.stringify(m.embeds);
      if (m?.attachments?.length) snapText += " " + JSON.stringify(m.attachments);
      if (snapText) sources.push({ text: snapText.trim(), source: "forward", label: "forward" });
    }
  }

  if (savedMessage.data.poll) {
    const p = savedMessage.data.poll;
    if (p.question?.text) {
      sources.push({ text: p.question.text, source: "poll", label: "poll question" });
    }
    for (let i = 0; i < (p.answers ?? []).length; i++) {
      const a = p.answers![i];
      if (a?.text) {
        sources.push({ text: a.text, source: "poll", label: `poll option ${i + 1}` });
      }
    }
  }

  return sources;
}
