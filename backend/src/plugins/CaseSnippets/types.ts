import { BasePluginType, guildPluginMessageCommand, pluginUtils } from "vety";
import { z } from "zod";
import { GuildCaseSnippets } from "../../data/GuildCaseSnippets.js";
import { CommonPlugin } from "../Common/CommonPlugin.js";

export const zCaseSnippetsConfig = z.strictObject({
  can_manage: z.boolean().default(false),
  // Hardcoded snippets defined in the server config. These cannot be created or deleted via commands.
  // Keys follow the same rules as snippet names created via command, and are lowercased on load.
  snippets: z
    .record(
      z
        .string()
        .max(100)
        .regex(/^[a-z0-9_-]+$/i, "Snippet name may only contain letters, numbers, underscores, and hyphens"),
      z.string(),
    )
    .default({}),
});

export interface CaseSnippetsPluginType extends BasePluginType {
  configSchema: typeof zCaseSnippetsConfig;
  state: {
    snippets: GuildCaseSnippets;
    common: pluginUtils.PluginPublicInterface<typeof CommonPlugin>;
  };
}

export const caseSnippetsCmd = guildPluginMessageCommand<CaseSnippetsPluginType>();
