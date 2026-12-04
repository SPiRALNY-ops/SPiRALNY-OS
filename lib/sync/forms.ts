/**
 * Form entries: WPForms "Spiral OS entry" notification emails in Gmail ->
 * spiral.form_entries, plus the person record for each entry.
 */
import { HttpError } from "@/lib/sources/http";
import { todayIn } from "@/lib/analytics/range";
import { upsertPerson } from "@/lib/people";
import { emit } from "@/lib/automations/events";
import { normalizePlan } from "@/lib/plans";
import { getMessage, listMessageIds, readMessage } from "@/lib/sources/gmail";
import { verifiedSender } from "@/lib/sources/mail-auth";
import { parseSpiralEntry } from "@/lib/sources/wpforms-email";
import { hasRows } from "./store";
import type { SourceResult, SyncContext } from "./types";

/** Re-read a couple of days before the newest stored email; duplicates are skipped by message ID. */
const OVERLAP_DAYS = 2;

/** Who may send the notifications when the setting is missing: Spiral NY's own domain. */
export const DEFAULT_FORM_SENDERS = ["spiralny.com"];

/** OpsLabs' own test entries (our addresses) never count as Spiral NY leads. */
export const TEST_EMAIL_DOMAINS = ["outreachify.io"];
const isTestEntry = (email: string | null) => Boolean(email && TEST_EMAIL_DOMAINS.some((d) => email.endsWith(`@${d}`)));

export async function syncForms(ctx: SyncContext): Promise<SourceResult> {
  const { db, config } = ctx;
  const token = await ctx.googleToken!();

  const [latest] = await db.query<{ at: Date | string | null }>("select max(received_at) as at from spiral.form_entries");
  let q = config.gmailQuery;
  if (latest?.at) {
    const since = new Date(new Date(latest.at).getTime() - OVERLAP_DAYS * 86_400_000);
    // Gmail's after: takes a calendar date (YYYY/MM/DD).
    q += ` after:${since.toISOString().slice(0, 10).replaceAll("-", "/")}`;
  }

  const ids = await listMessageIds(ctx.fetch, token, q);
  const known = ids.length
    ? new Set(
        (
          await db.query<{ id: string }>(
            "select gmail_message_id as id from spiral.form_entries where gmail_message_id = any($1::text[])",
            [ids],
          )
        ).map((r) => r.id),
      )
    : new Set<string>();

  let written = 0;
  let ignored = 0;
  let tests = 0;
  let unverified = 0;
  const days: string[] = [];
  for (const id of ids.filter((i) => !known.has(i))) {
    // One email that can't be read or stored (anyone can send this subject: a NUL, a broken
    // character, a value the database refuses) never keeps the real sign-ups after it out; it isn't
    // stored, so the next check tries it again.
    try {
      const read = readMessage(await getMessage(ctx.fetch, token, id));
      const clean = (v: string) => v.replace(/\u0000/g, "").toWellFormed();
      const message = { ...read, subject: clean(read.subject), text: clean(read.text) };
      const entry = parseSpiralEntry(message.subject, message.text);
      if (!entry) {
        ignored++;
        continue;
      }
      if (isTestEntry(entry.email)) {
        tests++;
        continue;
      }
      // Anyone can send an email with this subject. Only one Gmail confirms came from Spiral NY's own
      // website may add or move a lead or start an automation; any other still counts in Analytics.
      const sender = verifiedSender(message.headers, config.formSenders ?? DEFAULT_FORM_SENDERS);
      if (!sender.verified) unverified++;
      await db.transaction(async (tx) => {
        const personId = !sender.verified ? null : await upsertPerson(tx, {
          fullName: entry.fullName,
          email: entry.email,
          phone: entry.phone,
          licenseNumber: entry.licenseNumber,
          seenAt: message.receivedAt,
          signed: entry.entryType === "complete",
          plan: normalizePlan(entry.plan),
          origin: "website",
        });
        const inserted = await tx.query(
          `insert into spiral.form_entries
             (gmail_message_id, form_id, form_name, entry_id, entry_type, received_at, full_name, email, phone,
              license_number, plan, amount_cents, page_url, fields, person_id, sender, sender_verified)
           values ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17)
           on conflict (gmail_message_id) do nothing
           returning id`,
          [
            message.id,
            entry.formId,
            entry.formName,
            entry.entryId,
            entry.entryType,
            message.receivedAt.toISOString(),
            entry.fullName,
            entry.email,
            entry.phone,
            entry.licenseNumber,
            entry.plan,
            entry.amountCents,
            entry.pageUrl,
            JSON.stringify(entry.fields),
            personId,
            sender.from,
            sender.verified,
          ],
        );
        // A form filled on the website (finished or not) may start automations: welcome emails,
        // "you didn't finish". Its own time, so an old entry read late never starts anything new.
        if (inserted.length && personId)
          await emit(tx, {
            type: "form.submitted",
            personId,
            at: message.receivedAt,
            data: {
              formId: entry.formId,
              formName: entry.formName,
              formKind: "signup",
              entryType: entry.entryType,
              plan: normalizePlan(entry.plan),
              // Where they filled it ("pick up where you left off" links back there).
              ...(entry.pageUrl ? { pageUrl: entry.pageUrl } : {}),
            },
          });
      });
      written++;
      days.push(todayIn(config.timezone, message.receivedAt));
      } catch (error) {
      // Gmail itself failing (down, a refused token) still fails the check, as before.
      if (error instanceof HttpError) throw error;
      console.error(`Form emails: message ${id} couldn't be stored, skipped this time:`, error);
    }
  }

  const note =
    (ignored ? ` ${ignored} matching ${ignored === 1 ? "email was" : "emails were"} not Spiral OS entries and ${ignored === 1 ? "was" : "were"} ignored.` : "") +
    (tests ? ` ${tests} OpsLabs test entr${tests === 1 ? "y was" : "ies were"} skipped.` : "") +
    (unverified
      ? ` ${unverified} entr${unverified === 1 ? "y" : "ies"} came from a sender Gmail couldn't confirm as Spiral NY's website (FORM_EMAIL_SENDERS), so ${unverified === 1 ? "it counts" : "they count"} in Analytics only and didn't touch Leads.`
      : "");
  if (!(await hasRows(db, "spiral.form_entries"))) {
    return {
      status: "skipped",
      rows: 0,
      message: `Gmail is connected, but no "Spiral OS entry" emails have arrived yet.${note}`,
    };
  }
  days.sort();
  return {
    status: "success",
    rows: written,
    rangeStart: days[0] ?? null,
    rangeEnd: days.at(-1) ?? null,
    message: `${written} new form entr${written === 1 ? "y" : "ies"}.${note}`,
  };
}
