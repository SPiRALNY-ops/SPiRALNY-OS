"use server";

/**
 * Newsletters in Settings. Anyone on the team writes and tests one; Marcel and OpsLabs schedule,
 * unschedule and stop them (a newsletter goes to many people at once). Every action checks the
 * signed-in user and parses its input; the store re-checks the state under a row lock.
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { isManager, requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";
import { queueMessage } from "@/lib/messaging/outbox";
import { sendNow } from "@/lib/messaging/server";
import { readSettings } from "@/lib/messaging/settings";
import type { MessageStatus } from "@/lib/messaging/types";
import { composeNewsletter, logoUrlFor } from "@/lib/newsletters/compose";
import { Audience, Draft, NAME_MAX, wordsProblems } from "@/lib/newsletters/rules";
import { kickNewsletters } from "@/lib/newsletters/server";
import * as store from "@/lib/newsletters/store";
import { zonedInstant } from "@/lib/time";

const NOT_YOURS = { ok: false as const, error: "Only Marcel or OpsLabs can send newsletters." };
const id = z.uuid();
const base = z.string().datetime();

export async function createNewsletterAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const user = await requireUser();
  const p = parse(z.object({ name: z.string().trim().min(1, "Give the newsletter a name.").max(NAME_MAX, `Keep the name under ${NAME_MAX} characters.`) }), input);
  if (!p.ok) return p;
  const r = await store.createNewsletter(await getDb(), user.id, p.data.name);
  if (r.ok) refresh();
  return r;
}

export async function saveNewsletterAction(input: unknown): Promise<ActionResult<{ updatedAt: string }>> {
  const user = await requireUser();
  const p = parse(z.object({ id, base, draft: Draft }), input);
  if (!p.ok) return p;
  const r = await store.saveNewsletter(await getDb(), user.id, p.data.id, p.data.base, p.data.draft);
  if (r.ok) refresh();
  return r;
}

/** How many people "Who gets it" reaches now (read only; asked as the choices change). */
export async function countAudienceAction(input: unknown): Promise<ActionResult<{ count: store.AudienceCount }>> {
  await requireUser();
  const p = parse(Audience, input);
  if (!p.ok) return p;
  return { ok: true, count: await store.countAudience(await getDb(), p.data) };
}

/**
 * The newsletter as it is on screen (saved or not) to the signed-in person's own email, its fields
 * filled with their name. A test has no unsubscribe link: one would opt the team member out.
 */
export async function sendNewsletterTestAction(input: unknown): Promise<ActionResult<{ status: MessageStatus; note: string | null; to: string }>> {
  const user = await requireUser();
  const p = parse(z.object({ subject: Draft.shape.subject, body: Draft.shape.body }), input);
  if (!p.ok) return p;
  const problem = wordsProblems({ name: "test", ...p.data })[0];
  if (problem) return { ok: false, error: problem };
  const db = await getDb();
  const [me] = await db.query<{ email: string; full_name: string | null }>("select email, full_name from spiral.profiles where user_id = $1", [user.id]);
  if (!me) return { ok: false, error: "Your login has no profile yet." };
  const settings = await readSettings(db);
  const composed = composeNewsletter(p.data, { full_name: me.full_name, email: me.email, phone: null, plan: null }, {
    unsubscribeUrl: null,
    companyAddress: settings.companyAddress,
    logoUrl: logoUrlFor(env().APP_URL ?? null),
  });
  if (!composed.ok) return composed;
  const to = me.email.toLowerCase();
  const messageId = await queueMessage(db, {
    personId: null,
    channel: "email",
    purpose: "test",
    to,
    fromAddress: env().MAIL_SENDER,
    fromName: "Spiral NY",
    subject: `Test: ${composed.email.subject}`,
    bodyText: composed.email.text,
    bodyHtml: composed.email.html,
    senderId: user.id,
    quietHours: "ignore",
  });
  await sendNow(messageId).catch(() => undefined);
  const [row] = await db.query<{ status: MessageStatus; error: string | null }>("select status, error from spiral.messages where id = $1", [messageId]);
  return { ok: true, status: row?.status ?? "queued", note: row?.error ?? null, to };
}

const When = z.union([
  z.object({ kind: z.literal("now") }),
  z.object({
    kind: z.literal("later"),
    // A real calendar day ("2026-02-31" matches the pattern but isn't one).
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a day.")
      .refine((d) => {
        const t = new Date(`${d}T12:00:00Z`);
        return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d);
      }, "Pick a day."),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time."),
  }),
]);

export async function scheduleNewsletterAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ id, base, when: When }), input);
  if (!p.ok) return p;
  const w = p.data.when;
  const sendAt = w.kind === "now" ? new Date() : zonedInstant(w.day, Number(w.time.slice(0, 2)), Number(w.time.slice(3)), env().TIMEZONE);
  const r = await store.scheduleNewsletter(await getDb(), user.id, p.data.id, p.data.base, sendAt);
  if (r.ok) {
    if (w.kind === "now") kickNewsletters();
    refresh();
  }
  return r;
}

export async function unscheduleNewsletterAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ id }), input);
  if (!p.ok) return p;
  const r = await store.unscheduleNewsletter(await getDb(), user.id, p.data.id);
  if (r.ok) refresh();
  return r;
}

export async function stopNewsletterAction(input: unknown): Promise<ActionResult<{ sent: number; stopped: number }>> {
  const user = await requireUser();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ id }), input);
  if (!p.ok) return p;
  const r = await store.stopNewsletter(await getDb(), user.id, p.data.id);
  if (r.ok) refresh();
  return r;
}

export async function duplicateNewsletterAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const user = await requireUser();
  const p = parse(z.object({ id }), input);
  if (!p.ok) return p;
  const r = await store.duplicateNewsletter(await getDb(), user.id, p.data.id);
  if (r.ok) refresh();
  return r;
}

export async function deleteNewsletterAction(input: unknown): Promise<ActionResult> {
  await requireUser();
  const p = parse(z.object({ id }), input);
  if (!p.ok) return p;
  const r = await store.deleteNewsletter(await getDb(), p.data.id);
  if (r.ok) refresh();
  return r;
}
