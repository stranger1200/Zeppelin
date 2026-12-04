/**
 * In-memory store of config-defined snippets per guild.
 * Populated when CaseSnippetsPlugin loads and cleared when it unloads.
 * Allows resolveCaseSnippets to check config snippets without needing a plugin reference.
 * A guild being present in the store also means the CaseSnippets plugin is loaded for that guild.
 */
const store = new Map<string, Record<string, string>>();

export function setConfigSnippets(guildId: string, snippets: Record<string, string>): void {
  // Snippet lookups are case-insensitive, so normalise config keys to lowercase
  const normalised: Record<string, string> = {};
  for (const [name, text] of Object.entries(snippets)) {
    normalised[name.toLowerCase()] = text;
  }
  store.set(guildId, normalised);
}

export function getConfigSnippets(guildId: string): Record<string, string> {
  return store.get(guildId) ?? {};
}

export function clearConfigSnippets(guildId: string): void {
  store.delete(guildId);
}

export function isCaseSnippetsLoaded(guildId: string): boolean {
  return store.has(guildId);
}
