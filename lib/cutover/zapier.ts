/**
 * Spiral NY's Zaps, repointed from HighLevel to Spiral OS. Each did one thing in HighLevel, "Add or
 * update a contact" with a tag: Calendly and Cal.com bookings ("100% benefits"), the WPForms
 * programs ("welcome new agent", "park license", "referral agent"), Stripe payments ("welcome new
 * agent") and the abandoned-leads sheet ("Abandoned Leads"). Pointed at
 * POST /api/webhooks/zapier/contact (Webhooks by Zapier, with the shared secret), the same fields do
 * the same here: the person is found or added, blanks filled (never a field changed by hand), tags
 * added (which starts any automation waiting on them), and a note kept once.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { usPhone } from "@/lib/forms/answers";
import { upsertPerson } from "@/lib/people";
import { normalizePlan } from "@/lib/plans";

type Tx = Pick<Db, "query">;

/** The Zap's fields, whatever their spelling ("firstName", "first_name", "First Name"). */
export type ZapierContact = {
  email: string | null;
  phone: string | null;
  fullName: string | null;
  licenseNumber: string | null;
  plan: ReturnType<typeof normalizePlan>;
  state: "NY" | "GA" | null;
  tags: string[];
  notes: string[];
};

const key = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function readZapierContact(raw: Record<string, unknown>): ZapierContact | { error: string } {
  const f = new Map<string, string>();
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) continue;
    const s = Array.isArray(v) ? v.map(String).join(",") : String(v);
    if (s.trim()) f.set(key(k), s.trim());
  }
  const get = (...names: string[]) => names.map((n) => f.get(key(n))).find(Boolean) ?? null;
  const emailRaw = get("email", "email address");
  const email = emailRaw && EMAIL.test(emailRaw) ? emailRaw.toLowerCase().slice(0, 254) : null;
  const phoneRaw = get("phone", "phone number", "mobile");
  const phone = phoneRaw ? usPhone(phoneRaw) : null;
  if (!email && !phone) return { error: "A contact needs an email address or a US phone number." };
  const first = get("first name", "firstname");
  const last = get("last name", "lastname");
  const fullName = (get("name", "full name") ?? [first, last].filter(Boolean).join(" ")).replace(/\s+/g, " ").slice(0, 200) || null;
  const license = get("license number", "agent license number");
  const tags = (get("tags", "tag") ?? "")
    .split(",")
    .map((t) => t.trim().replace(/\s+/g, " ").slice(0, 60))
    .filter(Boolean);
  const notes = [get("notes", "note"), get("how can we help you", "message")].filter((n): n is string => Boolean(n)).map((n) => n.slice(0, 5000));
  return {
    email,
    phone,
    fullName: fullName && /\p{L}/u.test(fullName) && !fullName.includes("@") ? fullName : null,
    licenseNumber: license?.slice(0, 40) ?? null,
    plan: normalizePlan(get("agent title", "plan", "program")),
    state: stateOf(get("state")),
    tags: [...new Set(tags.map((t) => t.toLowerCase()))].map((l) => tags.find((t) => t.toLowerCase() === l)!).slice(0, 10),
    notes,
  };
}

/** Spiral NY works in New York and Georgia: "New York", "ny" → NY; anything else isn't kept. */
export function stateOf(raw: string | null): "NY" | "GA" | null {
  const s = (raw ?? "").trim().toLowerCase().replace(/\./g, "");
  if (s === "ny" || s === "new york" || s === "nys" || s === "new york state") return "NY";
  if (s === "ga" || s === "georgia") return "GA";
  return null;
}

/** The shared secret Zapier sends (header x-spiral-secret, or Authorization: Bearer …). */
export function secretMatches(headers: Headers, secret: string | undefined): boolean {
  if (!secret || secret.length < 24) return false;
  const given = headers.get("x-spiral-secret") ?? headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

export type ZapierResult = { personId: string; tagsAdded: string[]; notesAdded: number };

export async function applyZapierContact(db: Db, c: ZapierContact, now = new Date()): Promise<ZapierResult | { error: string }> {
  return db.transaction(async (tx) => {
    const personId = await upsertPerson(tx, {
      fullName: c.fullName,
      email: c.email,
      phone: c.phone,
      licenseNumber: c.licenseNumber,
      seenAt: now,
      signed: false,
      plan: c.plan,
      origin: "website",
      via: "zapier",
    });
    if (!personId) return { error: "A contact needs an email address or a US phone number." };
    // Fills a blank state only, and never one the team set or cleared by hand.
    if (c.state) await tx.query("update spiral.people set state = coalesce(state, $2) where id = $1 and not ('state' = any(coalesce(edited_fields, '{}')))", [personId, c.state]);
    const tagsAdded: string[] = [];
    for (const name of c.tags) if (await addTag(tx, personId, name)) tagsAdded.push(name);
    let notesAdded = 0;
    for (const body of c.notes) {
      const rows = await tx.query(
        `insert into spiral.lead_notes (person_id, body, source, external_id, author_name, created_at) values ($1, $2, 'zapier', $3, 'Zapier', $4)
         on conflict (source, external_id) where external_id is not null do nothing returning id`,
        [personId, body, createHash("sha256").update(`${personId}\n${body}`).digest("hex"), now.toISOString()],
      );
      notesAdded += rows.length;
    }
    return { personId, tagsAdded, notesAdded };
  });
}

/** Adds the tag (made if new); true when the person didn't have it, and only then the event. */
async function addTag(tx: Tx, personId: string, name: string): Promise<boolean> {
  let [tag] = await tx.query<{ id: string; name: string }>("select id, name from spiral.tags where lower(name) = lower($1)", [name]);
  if (!tag) [tag] = await tx.query<{ id: string; name: string }>("insert into spiral.tags (name) values ($1) on conflict (lower(name)) do update set name = spiral.tags.name returning id, name", [name]);
  const added = await tx.query("insert into spiral.person_tags (person_id, tag_id) values ($1, $2) on conflict do nothing returning tag_id", [personId, tag.id]);
  if (!added.length) return false;
  await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'tag_added', $2::jsonb)", [personId, JSON.stringify({ tagId: tag.id, tag: tag.name, via: "Zapier" })]);
  await emit(tx, { type: "tag.added", personId, data: { tag: tag.name } });
  return true;
}
