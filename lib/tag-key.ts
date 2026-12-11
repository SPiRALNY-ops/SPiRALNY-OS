/**
 * A tag however it's spelled: any case and spacing, "licence" or "license", "asociation" or "association".
 * HighLevel spells two of Spiral NY's agent tags "welcome new agent no licence" and "successful licensing
 * asociation"; the same words typed the usual way are the same tag to automations and the import.
 * Client-safe.
 */
export function tagKey(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\blicence\b/g, "license")
    .replace(/\basociation\b/g, "association");
}
