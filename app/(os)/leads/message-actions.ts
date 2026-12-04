"use server";

/**
 * Conversations: sending, scheduling, canceling and resending emails and texts, reading and
 * marking them, tags and opt-outs. Each action checks the user and its input (lib/leads/action-kit.ts).
 * A message sent "now" is sent before the action answers, so the page shows how it went.
 */
import { refresh } from "next/cache";
import { isManager } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { leadsUser, parse, run } from "@/lib/leads/action-kit";
import * as m from "@/lib/leads/messaging";
import * as S from "@/lib/leads/schemas";
import { tagChoicesFrom } from "@/lib/leads/queries";
import type { TagChoice } from "@/lib/leads/types";
import { connections, sendNow } from "@/lib/messaging/server";
import { ceilingFrom } from "@/lib/messaging/settings";
import type { MessageStatus } from "@/lib/messaging/types";

function sendContext(): m.SendContext {
  const e = env();
  const c = connections();
  return {
    ceiling: ceilingFrom(e),
    connected: { email: c.email.connected, sms: c.sms.connected },
    timeZone: e.TIMEZONE,
    now: new Date(),
    mailSender: e.MAIL_SENDER,
  };
}

export type SendOutcome =
  | { ok: true; messageId: string; status: MessageStatus | "scheduled"; note: string | null }
  | { ok: false; error: string; code?: string; quietUntil?: string; quietLabel?: string };

/** After queueing: send it now (unless scheduled) and say how it went. */
async function deliver(messageId: string, scheduled: boolean): Promise<SendOutcome> {
  const db = await getDb();
  if (!scheduled) {
    try {
      await sendNow(messageId);
    } catch (error) {
      // It stays queued; the background tick sends it in a few seconds.
      console.error("[messages] send now failed", error instanceof Error ? error.message : error);
    }
  }
  const [row] = await db.query<{ status: MessageStatus; error: string | null }>("select status, error from spiral.messages where id = $1", [messageId]);
  refresh();
  return { ok: true, messageId, status: scheduled ? "scheduled" : (row?.status ?? "queued"), note: row?.error ?? null };
}

export async function sendMessage(input: unknown): Promise<SendOutcome> {
  const user = await leadsUser();
  const parsed = parse(S.SendMessage, input);
  if (!parsed.ok) return parsed;
  const r = await m.queueFromComposer(await getDb(), user.id, parsed.data, sendContext());
  if (!r.ok) return r;
  return deliver(r.messageId, r.scheduled);
}

export async function resendMessage(input: unknown): Promise<SendOutcome> {
  const user = await leadsUser();
  const parsed = parse(S.MessageRef, input);
  if (!parsed.ok) return parsed;
  const r = await m.queueResend(await getDb(), user.id, parsed.data);
  if (!r.ok) return r;
  return deliver(r.messageId, false);
}

export async function cancelMessage(input: unknown) {
  return run(S.MessageRef, input, m.cancelScheduled);
}
export async function markConversationRead(input: unknown) {
  return run(S.LeadRef, input, m.markRead);
}
export async function markConversationUnread(input: unknown) {
  return run(S.LeadRef, input, m.markUnread);
}
export async function setConversationDone(input: unknown) {
  return run(S.SetDone, input, m.setDone);
}
export async function addLeadTag(input: unknown) {
  return run(S.AddTag, input, m.addTag);
}
/** The tags to pick from (bulk Tag… loads them when it opens), with what each starts. */
export async function tagChoicesAction(): Promise<TagChoice[]> {
  await leadsUser();
  return tagChoicesFrom(await getDb());
}
export async function removeLeadTag(input: unknown) {
  return run(S.RemoveTag, input, m.removeTag);
}
/** Anyone on the team may stop emails or texts; only Marcel or OpsLabs may allow them again. */
export async function setLeadOptOut(input: unknown) {
  const user = await leadsUser();
  const parsed = parse(S.SetOptOut, input);
  if (!parsed.ok) return parsed;
  if (!parsed.data.optedOut && !isManager(user)) return { ok: false as const, error: "Only Marcel or OpsLabs can let them get messages again." };
  const r = await m.setOptOut(await getDb(), user.id, parsed.data);
  refresh();
  return r;
}
