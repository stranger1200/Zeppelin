import { getConfigSnippets, isCaseSnippetsLoaded } from "../plugins/CaseSnippets/configSnippetsStore.js";
import { GuildCaseSnippets } from "../data/GuildCaseSnippets.js";

const SNIPPET_PATTERN = /\{\{([a-z0-9_-]+)\}\}/gi;

/**
 * Looks up the values of all {{snippet_name}} placeholders in the given text.
 * Config-defined snippets (set in the server YAML) take priority over DB snippets.
 * Returns the found snippets and the names of placeholders that have no matching snippet.
 */
async function lookupCaseSnippets(
  guildId: string,
  text: string,
): Promise<{ snippetMap: Map<string, string>; unresolved: string[] }> {
  const snippetMap = new Map<string, string>();
  const unresolved: string[] = [];

  const names = new Set<string>();
  for (const match of text.matchAll(SNIPPET_PATTERN)) {
    names.add(match[1].toLowerCase());
  }

  if (names.size === 0) {
    return { snippetMap, unresolved };
  }

  const configSnippets = getConfigSnippets(guildId);
  const snippetRepo = GuildCaseSnippets.getGuildInstance(guildId);

  for (const name of names) {
    if (Object.hasOwn(configSnippets, name)) {
      snippetMap.set(name, configSnippets[name]);
    } else {
      const dbSnippet = await snippetRepo.get(name);
      if (dbSnippet) {
        snippetMap.set(name, dbSnippet.text);
      } else {
        unresolved.push(name);
      }
    }
  }

  return { snippetMap, unresolved };
}

/**
 * Replaces all {{snippet_name}} placeholders in the given text with their stored values
 * for the specified guild.
 * Config-defined snippets (set in the server YAML) take priority over DB snippets.
 * Placeholders with no matching snippet are left unchanged.
 * Does nothing if the CaseSnippets plugin is not loaded for the guild.
 */
export async function resolveCaseSnippets(guildId: string, text: string): Promise<string> {
  if (!text || !text.includes("{{") || !isCaseSnippetsLoaded(guildId)) {
    return text;
  }

  const { snippetMap } = await lookupCaseSnippets(guildId, text);
  if (snippetMap.size === 0) {
    return text;
  }

  return text.replace(SNIPPET_PATTERN, (_, name: string) => snippetMap.get(name.toLowerCase()) ?? `{{${name}}}`);
}

/**
 * Returns the names of {{snippet_name}} placeholders in the given text that don't match any snippet.
 * Returns an empty array if the CaseSnippets plugin is not loaded for the guild.
 */
export async function getUnresolvedCaseSnippets(guildId: string, text: string): Promise<string[]> {
  if (!text || !text.includes("{{") || !isCaseSnippetsLoaded(guildId)) {
    return [];
  }

  const { unresolved } = await lookupCaseSnippets(guildId, text);
  return unresolved;
}
