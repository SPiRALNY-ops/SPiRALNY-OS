"use server";

/**
 * What the Settings page changes. Sending switches, tags and lifting opt-outs are the owner's (and
 * OpsLabs'); everyone manages their own alerts and signature, the templates, and adding opt-outs.
 * Each action checks the user and parses its input before touching anything.
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser, type User } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";
import * as admin from "@/lib/messaging/admin";
import * as fields from "@/lib/leads/custom-fields";
import { queueMessage } from "@/lib/messaging/outbox";
import { personalEmailHtml, personalEmailText } from "@/lib/messaging/render";
import { sendNow } from "@/lib/messaging/server";
import { readSettings, MessagingSettings, normalizeAddress, postalAddressProblem, writeSettings } from "@/lib/messaging/settings";
import { emailingAutomationsOn } from "@/lib/automations/engine";
import type { MessageStatus } from "@/lib/messaging/types";

const isManager = (u: User) => u.role === "owner" || u.role === "opslabs";
const NOT_YOURS = { ok: false as const, error: "Only Marcel or OpsLabs can change this." };

async function signedIn() {
  return requireUser();
}

const id = z.uuid();
const channel = z.enum(["email", "sms"]);

/**
 * The rules only. Off/Test/On and Pause save on their own (setSendingMode, setSendingPaused): a page
 * opened before someone paused must never un-pause by saving its rules. (Older pages still send
 * modes and paused; zod drops them.)
 */
const SendingInput = z.object({
  quietStart: z.coerce.number().int().min(0).max(23),
  quietEnd: z.coerce.number().int().min(1).max(24),
  emailDailyCap: z.coerce.number().int().min(1, "At least 1 a day.").max(2000, "Google allows at most 2,000 a day."),
  companyAddress: z.string().trim().max(200),
  testAddresses: z.string().max(2000),
});

export async function saveSending(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(SendingInput, input);
  if (!p.ok) return p;
  const lines = p.data.testAddresses.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  const bad = lines.filter((l) => !normalizeAddress(l));
  if (bad.length) return { ok: false, error: `“${bad[0]}” isn't an email or a phone number.` };
  if (lines.length > 20) return { ok: false, error: "Keep the test list to 20 addresses." };
  if (p.data.quietEnd <= p.data.quietStart) return { ok: false, error: "Texts must be allowed for at least an hour a day." };
  const db = await getDb();
  // Everything this form doesn't change (the switches, the call settings) stays as it is now.
  const current = await readSettings(db);
  const parsed = MessagingSettings.safeParse({
    ...current,
    quietHours: { start: p.data.quietStart, end: Math.min(p.data.quietEnd, 23) },
    emailDailyCap: p.data.emailDailyCap,
    companyAddress: p.data.companyAddress,
    testAddresses: lines.map((l) => normalizeAddress(l)!),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Something in that wasn't right." };
  const problem = postalAddressProblem(parsed.data, current, await emailingAutomationsOn(db));
  if (problem) return { ok: false, error: problem };
  await writeSettings(db, user.id, parsed.data);
  refresh();
  return { ok: true };
}

/** One part of the sending settings, saved on its own (so it never saves the form's other unsaved edits). */
async function patchSending(change: (current: MessagingSettings) => MessagingSettings): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const db = await getDb();
  const current = await readSettings(db);
  const parsed = MessagingSettings.safeParse(change(current));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Something in that wasn't right." };
  const problem = postalAddressProblem(parsed.data, current, await emailingAutomationsOn(db));
  if (problem) return { ok: false, error: problem };
  await writeSettings(db, user.id, parsed.data);
  refresh();
  return { ok: true };
}

/** Email or texts: Off, Test or On, at once (like an automation's switch). */
export async function setSendingMode(input: unknown): Promise<ActionResult> {
  const p = parse(z.object({ channel, mode: z.enum(["outbox", "allowlist", "live"]) }), input);
  if (!p.ok) return p;
  return patchSending((s) => ({ ...s, modes: { ...s.modes, [p.data.channel]: p.data.mode } }));
}

/** "Pause all sending" / "Resume all sending". */
export async function setSendingPaused(input: unknown): Promise<ActionResult> {
  const p = parse(z.object({ paused: z.boolean() }), input);
  if (!p.ok) return p;
  return patchSending((s) => ({ ...s, paused: p.data.paused }));
}

const CallsInput = z.object({
  ringUserId: z.uuid().nullable(),
  ringSeconds: z.number().int().min(10).max(60),
  recordingNotice: z.string().trim().min(10, "The recording notice is too short.").max(300),
  outboundNotice: z.string().trim().min(10, "The notice for leads you call is too short.").max(300),
  voicemailGreeting: z.string().trim().min(10, "The voicemail greeting is too short.").max(400),
});

/** Who calls to Spiral NY's number ring, and what callers and called leads hear (Marcel approves the words). */
export async function saveCalls(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(CallsInput, input);
  if (!p.ok) return p;
  const db = await getDb();
  if (p.data.ringUserId) {
    const [u] = await db.query<{ cell_phone: string | null }>("select cell_phone from spiral.profiles where user_id = $1 and role in ('owner', 'team')", [p.data.ringUserId]);
    if (!u?.cell_phone) return { ok: false, error: "That person has no cell in Spiral OS yet: they add it under Settings, Alerts and signature." };
  }
  const current = await readSettings(db);
  await writeSettings(db, user.id, { ...current, calls: p.data });
  refresh();
  return { ok: true };
}

const ProfileInput = z.object({ cellPhone: z.string().trim().max(40), textAlerts: z.boolean(), emailSignature: z.string().max(2000) });
export async function saveMyProfile(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  const p = parse(ProfileInput, input);
  if (!p.ok) return p;
  const r = await admin.saveProfile(await getDb(), user.id, { ...p.data, cellPhone: p.data.cellPhone || null });
  refresh();
  return r;
}

const TemplateInput = z.object({
  id: id.nullable(),
  name: z.string().trim().min(1, "Name the template.").max(80, "Keep the name under 80 characters."),
  channel,
  subject: z.string().trim().max(200).nullable(),
  body: z.string().max(200000),
  format: z.enum(["text", "html"]),
});
export async function saveTemplate(input: unknown) {
  const user = await signedIn();
  const p = parse(TemplateInput, input);
  if (!p.ok) return p;
  const r = await admin.saveTemplate(await getDb(), user.id, p.data);
  refresh();
  return r;
}
export async function deleteTemplate(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  const p = parse(z.object({ id }), input);
  if (!p.ok) return p;
  const r = await admin.archiveTemplate(await getDb(), user.id, p.data);
  refresh();
  return r;
}

export async function renameTag(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ id, name: z.string().trim().min(1, "Name the tag.").max(60) }), input);
  if (!p.ok) return p;
  const r = await admin.renameTag(await getDb(), user.id, p.data);
  refresh();
  return r;
}
export async function deleteTag(input: unknown) {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ id }), input);
  if (!p.ok) return p;
  const r = await admin.deleteTag(await getDb(), user.id, p.data);
  refresh();
  return r;
}

/** Opt-outs also cover calls ("do not call"). */
const optOutChannel = z.enum(["email", "sms", "call"]);
const OptOutInput = z.object({ channel: optOutChannel, address: z.string().trim().min(1, "Type an email or a number.").max(200) });
export async function addOptOut(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  const p = parse(OptOutInput, input);
  if (!p.ok) return p;
  const r = await admin.addOptOut(await getDb(), user.id, p.data);
  refresh();
  return r;
}
export async function removeOptOut(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ channel: optOutChannel, address: z.string().max(200), theyAsked: z.boolean().optional() }), input);
  if (!p.ok) return p;
  const r = await admin.removeOptOut(await getDb(), user.id, p.data);
  refresh();
  return r;
}

/**
 * "Send a test to me": a short email to your own login address, or a text to your own cell, through
 * the same pipeline and gate as everything else (so it shows exactly what sending does right now).
 */
export async function sendTest(input: unknown): Promise<ActionResult<{ status: MessageStatus; note: string | null }>> {
  const user = await signedIn();
  const p = parse(z.object({ channel }), input);
  if (!p.ok) return p;
  const db = await getDb();
  const to = await admin.testAddress(db, user.id, p.data.channel);
  if (!to) return { ok: false, error: p.data.channel === "email" ? "Your login has no profile yet." : "Add your cell number first (Your alerts, below)." };
  const words = `This is a test from Spiral OS, sent ${new Date().toLocaleString("en-US", { timeZone: env().TIMEZONE, dateStyle: "medium", timeStyle: "short" })}. If you got it, ${p.data.channel === "email" ? "email" : "texting"} works.`;
  const messageId = await queueMessage(db, {
    personId: null,
    channel: p.data.channel,
    purpose: "test",
    to,
    fromAddress: p.data.channel === "email" ? env().MAIL_SENDER : null,
    fromName: "Spiral OS",
    subject: p.data.channel === "email" ? "Spiral OS test email" : null,
    bodyText: p.data.channel === "email" ? personalEmailText(words, null) : words,
    bodyHtml: p.data.channel === "email" ? personalEmailHtml(words, null) : null,
    senderId: user.id,
    quietHours: "ignore",
  });
  await sendNow(messageId).catch(() => undefined);
  const [row] = await db.query<{ status: MessageStatus; error: string | null }>("select status, error from spiral.messages where id = $1", [messageId]);
  return { ok: true, status: row?.status ?? "queued", note: row?.error ?? null };
}

// ---- Lead fields --------------------------------------------------------------------------------

const FieldKind = z.enum(["text", "long_text", "url", "date", "number", "select"]);
const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const options = z.array(z.string().max(80)).max(50);

export async function createLeadField(input: unknown) {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ label: z.string().trim().min(1, "Name the field.").max(60, "Keep the name under 60 characters."), kind: FieldKind, options }), input);
  if (!p.ok) return p;
  const r = await fields.createFieldDef(await getDb(), p.data);
  refresh();
  return r;
}
export async function updateLeadField(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ key: fieldKey, label: z.string().trim().min(1, "Name the field.").max(60), options }), input);
  if (!p.ok) return p;
  const r = await fields.updateFieldDef(await getDb(), p.data);
  refresh();
  return r;
}
export async function hideLeadField(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ key: fieldKey }), input);
  if (!p.ok) return p;
  const r = await fields.archiveFieldDef(await getDb(), p.data);
  refresh();
  return r;
}
export async function showLeadField(input: unknown): Promise<ActionResult> {
  const user = await signedIn();
  if (!isManager(user)) return NOT_YOURS;
  const p = parse(z.object({ key: fieldKey }), input);
  if (!p.ok) return p;
  const r = await fields.restoreFieldDef(await getDb(), p.data);
  refresh();
  return r;
}
