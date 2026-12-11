/**
 * The import's rules that Settings shows in words: the key tags, and why a contact comes across.
 * Client-safe (no database or network code); lib/highlevel/map.ts applies them.
 */
import { tagKey } from "@/lib/tag-key";

/**
 * Tags that mean someone joined Spiral NY as an agent (Spiral NY confirmed the list, 2026-12-11), spelled as
 * HighLevel has them: "no licence" and "asociation". The correct spellings count too (`tagKey`).
 */
export const AGENT_TAGS = ["spiralny agent", "welcome new agent", "welcome new agent no licence", "referral agent", "park license", "successful licensing asociation"];
/** Tags that mean a real lead or agent (the plan's list; "opt-out" alone is not a lead). */
export const KEY_TAGS = [...AGENT_TAGS, "100% benefits", "ce course coupon code", "in-person meeting", "no show", "abandoned leads"];

const AGENT_KEYS = new Set(AGENT_TAGS.map(tagKey));
const KEY_KEYS = new Set(KEY_TAGS.map(tagKey));
export const isAgentTag = (tag: string) => AGENT_KEYS.has(tagKey(tag));
export const isKeyTag = (tag: string) => KEY_KEYS.has(tagKey(tag));

export const REASONS = {
  form: "Filled a HighLevel form",
  appointment: "Had an appointment",
  pipeline: "Was in the Agent Recruiting pipeline",
  tag: "Has one of the key tags",
  reached_out: "Texted or called Spiral NY",
  by_hand: "The team texted, called or emailed them by hand",
} as const;
export type Reason = keyof typeof REASONS;
export const REASON_KEYS = Object.keys(REASONS) as Reason[];

/** After this long with nothing happening, a lead comes across as Not interested. */
export const DORMANT_DAYS = 182;

/** Spiral NY's own email domains (the website's, and the ones HighLevel sent from). */
export const OWN_DOMAINS = ["spiralny.com", "spiralnyrealestate.com", "spiralnewyork.com"];
/** Shared inboxes, not people: never a lead. */
const ROLE_INBOX = /^(info|support|admin|hello|office|team|contact|noreply|no-reply|donotreply|marketing|billing|accounts|careers|jobs|hr|sales|help)$/;

/**
 * An address that belongs to Spiral NY itself: a shared inbox on one of its domains (info@,
 * support@), or a member of the team. Such a contact never comes across as a lead; an agent's own
 * name@spiralny.com address does.
 */
export function isOwnAddress(email: string | null | undefined, team: Set<string>): boolean {
  const e = email?.trim().toLowerCase();
  if (!e) return false;
  if (team.has(e)) return true;
  const [local, domain] = e.split("@");
  return OWN_DOMAINS.some((d) => domain === d || domain?.endsWith(`.${d}`)) && ROLE_INBOX.test(local);
}
