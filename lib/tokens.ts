/**
 * The words of a message, as the chip editor shows them: plain words, merge fields
 * ({{first_name|there}}) and, in an email, links ([words](https://…), or a field as the address).
 * The text stays the one format everything else reads (sending, checks, previews); this only splits
 * it, with each piece's place in the text, so an edit to one chip is a change to that slice.
 * Client-safe: no server code.
 */

export type Segment =
  | { type: "text"; start: number; end: number; text: string }
  | { type: "field"; start: number; end: number; raw: string; key: string; fallback: string | null }
  | { type: "link"; start: number; end: number; raw: string; words: string; href: string; ownLine: boolean };

const FIELD = /\{\{\s*([a-zA-Z_.]+)\s*(?:\|([^}]*))?\}\}/g;
/** Same as the email renderer's link (lib/automations/compose.ts), plus a field as the address. */
const LINK = /\[([^\]\n]{1,160})\]\(((?:https?:\/\/|mailto:)[^\s)]+|\{\{[^}\n]{1,200}\}\})\)/g;

export function tokenize(value: string, opts: { links: boolean }): Segment[] {
  type Hit = Exclude<Segment, { type: "text" }>;
  const hits: Hit[] = [];
  if (opts.links) {
    for (const m of value.matchAll(LINK)) {
      const start = m.index;
      const end = start + m[0].length;
      const before = value.slice(0, start);
      const after = value.slice(end);
      hits.push({ type: "link", start, end, raw: m[0], words: m[1], href: m[2], ownLine: /(^|\n)[ \t]*$/.test(before) && /^[ \t]*(\n|$)/.test(after) });
    }
  }
  for (const m of value.matchAll(FIELD)) {
    const start = m.index;
    if (hits.some((h) => start >= h.start && start < h.end)) continue; // a field inside a link's address
    hits.push({ type: "field", start, end: start + m[0].length, raw: m[0], key: m[1].toLowerCase(), fallback: m[2] === undefined ? null : m[2] });
  }
  hits.sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let at = 0;
  for (const h of hits) {
    if (h.start > at) out.push({ type: "text", start: at, end: h.start, text: value.slice(at, h.start) });
    out.push(h);
    at = h.end;
  }
  if (at < value.length) out.push({ type: "text", start: at, end: value.length, text: value.slice(at) });
  return out;
}

/** A field as it's written: {{key}} (blank stops the send), {{key|}} (blank leaves it out), {{key|words}}. */
export const fieldToken = (key: string, fallback: string | null) => `{{${key}${fallback === null ? "" : `|${fallback.replace(/[{}]/g, "")}`}}}`;
/**
 * A link as it's written. Square brackets can't be in the words. Round ones in the address are
 * written %28 and %29 (the same page), since a ")" ends the address for this and the email
 * renderer alike: "…/wiki/X_(y)" would lose its end.
 */
export const linkToken = (words: string, href: string) =>
  `[${words.replace(/[[\]\n]/g, " ").trim() || "Link"}](${href.trim().replace(/\(/g, "%28").replace(/\)/g, "%29")})`;

/** The short name on a field's chip ("First name"). HighLevel's spellings read the same. */
const CHIP_NAMES: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  name: "Full name",
  email: "Email",
  phone: "Phone",
  plan: "Plan",
  my_first_name: "Your first name",
  my_name: "Your name",
  appointment_date: "Meeting day",
  appointment_time: "Meeting time",
  appointment_place: "Meeting place",
  form_name: "Form name",
  form_page: "Form page",
  onboarding_link: "Welcome form link",
};
const ALIAS: Record<string, string> = {
  "contact.first_name": "first_name",
  "contact.firstname": "first_name",
  "contact.last_name": "last_name",
  "contact.lastname": "last_name",
  "contact.name": "full_name",
  "contact.full_name": "full_name",
  "contact.email": "email",
  "contact.phone": "phone",
  "user.first_name": "my_first_name",
  "user.name": "my_name",
};
export const canonicalField = (key: string) => ALIAS[key.toLowerCase()] ?? key.toLowerCase();
export const chipName = (key: string): string | null => CHIP_NAMES[canonicalField(key)] ?? null;
