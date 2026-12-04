/**
 * One record per person (the plan's foundation). Form entries, the lead sheet and Leads itself
 * create or update the person through here:
 *  - matched by email; else, when the email is new, by a phone number on a person with no email
 *    yet (so someone who first left only a phone isn't counted twice);
 *  - existing details are never blanked out, and fields the team changed by hand in Leads
 *    (`edited_fields`) are never overwritten;
 *  - the first-seen date only moves earlier.
 */
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { toE164 } from "@/lib/phone";
import type { Plan } from "@/lib/plans";

type Tx = Pick<Db, "query">;

export type Stage = "new" | "contacted" | "thinking" | "getting_license" | "signed" | "not_interested";
export type Origin = "website" | "lead_sheet" | "manual" | "highlevel" | "phone";

export type PersonMatch = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  license_number: string | null;
  stage: Stage;
  plan: Plan | null;
  origin: Origin;
  edited_fields: string[];
  removed_at: Date | string | null;
};

const MATCH_COLUMNS = "id, full_name, email, phone, license_number, stage, plan, origin, edited_fields, removed_at";

/** The person these contact details belong to, if Spiral OS already knows them. */
export async function findPerson(tx: Tx, c: { email: string | null; phone: string | null }): Promise<PersonMatch | null> {
  if (c.email) {
    const [byEmail] = await tx.query<PersonMatch>(
      `select ${MATCH_COLUMNS} from spiral.people where lower(email) = lower($1) limit 1`,
      [c.email],
    );
    if (byEmail) return byEmail;
  }
  if (c.phone) {
    // With an email in hand, only a phone-only person can be the same one (a different email
    // on the same phone is more likely a shared office line than the same agent).
    const [byPhone] = await tx.query<PersonMatch>(
      `select ${MATCH_COLUMNS} from spiral.people
        where phone = $1 ${c.email ? "and email is null" : ""}
        order by first_seen_at limit 1`,
      [c.phone],
    );
    if (byPhone) return byPhone;
  }
  return null;
}

export type PersonInput = {
  fullName: string | null;
  email: string | null;
  phone: string | null;
  licenseNumber: string | null;
  seenAt: Date;
  /** A completed sign-up form means they joined. */
  signed: boolean;
  /** The plan they chose or asked about, if known. */
  plan?: Plan | null;
  /** How a new person entered Spiral OS. */
  origin: "website" | "lead_sheet";
  /**
   * Whether this input may move the board: set Signed after a sign-up and fill the plan. The
   * lead sheet passes false (Spiral NY no longer runs leads from the sheet).
   */
  setStage?: boolean;
  /** What brought a new person in, for automations ("contact_form"); the origin when not given. */
  via?: string;
};

/** Creates or updates the person; returns their id, or null when there's no way to recognise them again. */
export async function upsertPerson(tx: Tx, p: PersonInput): Promise<string | null> {
  const email = p.email?.trim().toLowerCase() || null;
  const phone = p.phone || null;
  if (!email && !phone) return null; // e.g. an abandoned form with no contact details
  const setStage = p.setStage ?? true;
  // Nothing unique stops a text from this number (which makes a phone-only person under this lock,
  // personForPhone) and this delivery each adding the same number at once, with an email or without:
  // take the same lock, until this transaction ends, so the second one finds the first.
  const e164 = phone ? toE164(phone) : null;
  if (e164) await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`phone:${e164}`]);

  let existing = await findPerson(tx, { email, phone });
  if (!existing) {
    const stage: Stage = setStage && p.signed ? "signed" : "new";
    const [row] = await tx.query<{ id: string }>(
      `insert into spiral.people as people
         (full_name, email, phone, license_number, stage, stage_changed_at, first_seen_at, source, origin, plan)
       values ($1, $2, $3, $4, $5, $6::timestamptz, $6::timestamptz, $7, $8, $9)
       on conflict (lower(email)) where email is not null do nothing
       returning id`,
      [p.fullName, email, phone, p.licenseNumber, stage, p.seenAt.toISOString(), p.origin, p.origin, setStage ? (p.plan ?? null) : null],
    );
    if (row) {
      // A new lead from the website may start automations; the old lead sheet never does.
      await emit(tx, { type: "lead.created", personId: row.id, data: { via: p.via ?? p.origin }, at: p.seenAt, starts: p.origin === "website" });
      if (stage === "signed") await emit(tx, { type: "stage.changed", personId: row.id, data: { from: null, to: "signed", reason: "signed_up" }, at: p.seenAt, starts: p.origin === "website" });
      return row.id;
    }
    // Someone else (Add lead, or a second sync) created them a moment ago: update that one instead.
    existing = await findPerson(tx, { email, phone });
    if (!existing) throw new Error("A person with this email exists but couldn't be read back.");
  }

  const edited = new Set(existing.edited_fields ?? []);
  const set: string[] = ["first_seen_at = least(first_seen_at, $2::timestamptz)", "updated_at = now()"];
  const params: unknown[] = [existing.id, p.seenAt.toISOString()];
  const assign = (column: string, value: unknown) => {
    params.push(value);
    set.push(`${column} = $${params.length}`);
  };
  // Fill blanks only (and never a field the team changed by hand).
  const filled: { field: "email" | "phone"; to: string }[] = [];
  const fill = (column: keyof PersonMatch, value: string | null) => {
    if (value && !existing![column] && !edited.has(column)) {
      assign(column, value);
      if (column === "email" || column === "phone") filled.push({ field: column, to: value });
    }
  };
  fill("full_name", p.fullName);
  fill("email", email);
  fill("phone", phone);
  fill("license_number", p.licenseNumber);

  const events: { kind: "stage" | "created"; data: Record<string, unknown> }[] = [];
  let stageClock = false;
  // Known only from the old lead sheet until now: they've come in through the website, so they
  // join the board from today.
  if (p.origin === "website" && existing.origin === "lead_sheet") {
    assign("origin", "website");
    stageClock = true;
    events.push({ kind: "created", data: { via: "website" } });
  }
  if (setStage) {
    // A sign-up's plan replaces the plan they asked about; an inquiry only fills a blank.
    if (p.plan && !edited.has("plan") && (p.signed ? p.plan !== existing.plan : !existing.plan)) assign("plan", p.plan);
    // Paying is a fact: it moves the card to Signed even after a hand move.
    if (p.signed && existing.stage !== "signed") {
      assign("stage", "signed");
      stageClock = true;
      events.push({ kind: "stage", data: { from: existing.stage, to: "signed", reason: "signed_up" } });
    }
  }
  if (stageClock) set.push("stage_changed_at = now()");

  await tx.query(`update spiral.people set ${set.join(", ")} where id = $1`, params);
  // A website form that adds an email or phone to someone already known says so in their history:
  // anyone can type a known person's email into a public form, so a number that arrived that way is
  // something the team should be able to see before texting it.
  if (p.origin === "website")
    for (const f of filled)
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'field', $2::jsonb)", [
        existing.id,
        JSON.stringify({ field: f.field, from: null, to: f.to, via: p.via === "contact_form" ? "the contact form" : "a website form" }),
      ]);
  const starts = p.origin === "website";
  for (const e of events) {
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, $2, $3::jsonb)", [
      existing.id,
      e.kind,
      JSON.stringify(e.data),
    ]);
    if (e.kind === "created") await emit(tx, { type: "lead.created", personId: existing.id, data: { via: p.via ?? "website" }, at: p.seenAt, starts });
    else await emit(tx, { type: "stage.changed", personId: existing.id, data: e.data, at: p.seenAt, starts });
  }
  return existing.id;
}
