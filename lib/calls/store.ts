/**
 * Calls through Spiral NY's Twilio number, kept as messages (channel "call") on the lead:
 *  - In: the caller hears the recording notice, then the people it should ring are rung at once
 *    (the lead's assignee if they have a cell, else the person chosen in Settings, else everyone
 *    with a cell). Nobody answers: the voicemail greeting and the beep. A number Spiral OS doesn't
 *    know becomes a lead (one per number, as with texts). A call from a lead counts as them
 *    getting in touch (automations that stop on a reply stop), and a missed call texts the team.
 *  - Out (click to call): Twilio rings the team member's own cell first; when they answer, it calls
 *    the lead from Spiral NY's number. The lead hears the notice when they pick up, then they're
 *    connected. A connected call counts as the team reaching them (first contact, New → Contacted).
 *    Calls follow the texting switch: a test copy of Spiral OS never rings a real lead.
 *  - Recordings (both sides, from the answer) and voicemails are queued by their Twilio id, kept in
 *    Spiral OS's storage, then deleted from Twilio.
 */
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { alertTeam, personForPhone, teamCell } from "@/lib/messaging/inbound";
import { countAsContact } from "@/lib/messaging/outbox";
import { allowlist, readSettings, type MessagingSettings } from "@/lib/messaging/settings";
import { SUPPRESSION_LABELS, type SendMode, type SuppressionReason } from "@/lib/messaging/types";
import { isAutomatedSender, toE164 } from "@/lib/phone";
import { unshout } from "@/lib/leads/format";

type Tx = Pick<Db, "query">;

export type CallResult = "answered" | "no_answer" | "busy" | "voicemail" | "failed" | "canceled";

/**
 * Twilio's DialCallStatus in Spiral OS's words. "completed" alone isn't a conversation: a screen
 * nobody passed (a phone's own voicemail) is "completed" too, and only DialBridged says the two
 * sides were connected (Twilio changelog, 2020-12-09).
 */
export function resultOf(status: string | null | undefined, seconds: number, bridged?: string | null): CallResult {
  if ((status === "completed" || status === "answered") && seconds > 0 && bridged !== "false") return "answered";
  if (status === "busy") return "busy";
  if (status === "failed") return "failed";
  if (status === "canceled") return "canceled";
  return "no_answer";
}

const fmtPhone = (e164: string) => e164.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
const seconds = (v: string | null | undefined) => Math.max(0, Math.floor(Number(v) || 0));

// ---- in ------------------------------------------------------------------------------------

/**
 * A caller who hid their number: "anonymous"/"unknown" (any case), or the word spelled on a keypad
 * (ANONYMOUS 266696687, UNAVAILABLE 86282452253, RESTRICTED 7378742833, BLOCKED 2562533, UNKNOWN
 * 8656696, no caller ID 464), per Twilio's Help Center on blocked caller IDs.
 */
export function withheld(from: string): boolean {
  const f = from.trim().toLowerCase().replace(/^\+/, "");
  return !f || ["anonymous", "unknown", "restricted", "unavailable", "private", "266696687", "86282452253", "7378742833", "2562533", "8656696", "464"].includes(f);
}

export type InboundCall = { messageId: string; personId: string | null; ringTo: string[]; settings: MessagingSettings["calls"] };

/** A call to Spiral NY's number arrived: who it's from, the message, and whose phones to ring. */
export async function startInboundCall(db: Db, c: { callSid: string; from: string; to: string }): Promise<InboundCall> {
  const settings = (await readSettings(db)).calls;
  return db.transaction(async (tx) => {
    const [dup] = await tx.query<{ id: string; person_id: string | null }>("select id, person_id from spiral.messages where provider = 'twilio' and provider_id = $1", [c.callSid]);
    const from = withheld(c.from) ? null : toE164(c.from);
    // A withheld number, a short code, a toll-free line or a teammate's own cell never becomes a lead.
    const ownCell = await teamCell(tx, from);
    const known = from && !isAutomatedSender(c.from) && !ownCell;
    let personId: string | null = dup?.person_id ?? null;
    let messageId = dup?.id ?? null;
    if (!dup) {
      if (known) personId = (await personForPhone(tx, from)).id;
      const [row] = await tx.query<{ id: string }>(
        `insert into spiral.messages (person_id, channel, direction, status, purpose, from_address, to_address, body_text, snippet, provider, provider_id, sent_at, call_state)
         values ($1, 'call', 'in', 'received', 'conversation', $2, $3, '', 'Call', 'twilio', $4, now(), 'ringing') returning id`,
        [personId, from ?? c.from.slice(0, 40), toE164(c.to) ?? c.to.slice(0, 40), c.callSid],
      );
      messageId = row.id;
      // Calling counts as getting in touch: automations that stop when they reply, stop.
      if (personId) await emit(tx, { type: "message.received", personId, data: { channel: "call", messageId } });
    }
    // Never ring the phone that's calling (a teammate testing the line rings the others).
    const ringTo = (await ringTargets(tx, personId, settings)).filter((cell) => cell !== from);
    return { messageId: messageId!, personId, ringTo, settings };
  });
}

/** The cells to ring: the assignee's, else the chosen person's, else everyone's (owner and team). */
export async function ringTargets(tx: Tx, personId: string | null, settings: MessagingSettings["calls"]): Promise<string[]> {
  const cell = async (userId: string | null) =>
    userId ? ((await tx.query<{ cell_phone: string | null }>("select cell_phone from spiral.profiles where user_id = $1 and role in ('owner', 'team')", [userId]))[0]?.cell_phone ?? null) : null;
  if (personId) {
    const [p] = await tx.query<{ assigned_to: string | null }>("select assigned_to from spiral.people where id = $1", [personId]);
    const assignee = await cell(p?.assigned_to ?? null);
    if (assignee) return [assignee];
  }
  const chosen = await cell(settings.ringUserId);
  if (chosen) return [chosen];
  const all = await tx.query<{ cell_phone: string }>("select distinct cell_phone from spiral.profiles where cell_phone is not null and role in ('owner', 'team') order by cell_phone limit 10");
  return all.map((r) => r.cell_phone);
}

/** <Dial> finished: answered (done), or nobody picked up (a call in goes to voicemail next). */
export async function dialEnded(db: Tx, messageId: string, p: { status: string | null; duration: string | null; bridged?: string | null }): Promise<"done" | "voicemail"> {
  const result = resultOf(p.status, seconds(p.duration), p.bridged);
  const secs = result === "answered" ? seconds(p.duration) : 0;
  const [m] = await db.query<{ direction: "in" | "out"; person_id: string | null; sender_id: string | null }>(
    "select direction, person_id, sender_id from spiral.messages where id = $1 and channel = 'call'",
    [messageId],
  );
  if (!m) return "done";
  const voicemail = m.direction === "in" && result !== "answered";
  // A call in that someone answered was heard as it happened: it isn't left unread.
  await db.query(
    `update spiral.messages set call_result = $2, call_seconds = $3, call_state = $4, updated_at = now(),
            read_at = case when direction = 'in' and $2 = 'answered' then coalesce(read_at, now()) else read_at end
      where id = $1`,
    [messageId, result, secs, voicemail ? "voicemail" : "ended"],
  );
  if (m.direction === "out" && result === "answered") await countAsContact(db, { person_id: m.person_id, sender_id: m.sender_id, purpose: "conversation", channel: "call" });
  return voicemail ? "voicemail" : "done";
}

/** Where calls no lead belongs to (hidden and toll-free numbers) are listed, with their voicemails. */
export const HIDDEN_CALLS_PATH = "/settings/calls#calls-without-a-lead";

/**
 * The voicemail ended (or they hung up first): what they left, and a text to the team. A removed
 * lead's call alerts nobody (as with their texts); a hidden or toll-free caller's does only when
 * they left a voicemail, linking to where it plays.
 */
export async function voicemailEnded(db: Db, messageId: string, p: { duration: string | null; appUrl: string | null }): Promise<void> {
  const secs = seconds(p.duration);
  await db.transaction(async (tx) => {
    const [m] = await tx.query<{ person_id: string | null; from_address: string; call_state: string | null; full_name: string | null; removed: boolean }>(
      `select m.person_id, m.from_address, m.call_state, p.full_name, p.removed_at is not null as removed
         from spiral.messages m left join spiral.people p on p.id = m.person_id
        where m.id = $1 and m.channel = 'call' and m.direction = 'in' for update of m`,
      [messageId],
    );
    if (!m || m.call_state === "ended") return; // told already (Twilio may ask twice)
    await tx.query("update spiral.messages set call_result = $2, call_state = 'ended', updated_at = now() where id = $1", [messageId, secs > 0 ? "voicemail" : "no_answer"]);
    if (m.removed) return;
    const left = secs > 0 ? `: they left a voicemail (${secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${secs % 60} s`})` : "";
    const base = p.appUrl?.replace(/\/$/, "");
    if (!m.person_id) {
      if (!secs || (await teamCell(tx, m.from_address))) return;
      const who = /^\+\d+$/.test(m.from_address) ? fmtPhone(m.from_address) : "a hidden number";
      await alertTeam(tx, { personId: null, text: `Spiral OS: missed call from ${who}${left}.${base ? ` ${base}${HIDDEN_CALLS_PATH}` : ""}` });
      return;
    }
    const who = m.full_name ? unshout(m.full_name) : fmtPhone(m.from_address);
    await alertTeam(tx, { personId: m.person_id, text: `Spiral OS: missed call from ${who}${left}.${base ? ` ${base}/leads/${m.person_id}` : ""}` });
  });
}

export type HiddenCall = { id: string; from: string; at: string; result: string | null; seconds: number; voicemail: { id: string; name: string } | null };

/** The last calls no lead belongs to (hidden and toll-free numbers), newest first, with their voicemail. */
export async function callsWithoutALead(db: Tx, limit = 20): Promise<HiddenCall[]> {
  const rows = await db.query<{ id: string; from_address: string; at: Date | string; call_result: string | null; call_seconds: number | null; att_id: string | null; filename: string | null }>(
    `select m.id, m.from_address, coalesce(m.sent_at, m.created_at) as at, m.call_result, m.call_seconds, a.id as att_id, a.filename
       from spiral.messages m
       left join lateral (select id, filename from spiral.message_attachments where message_id = m.id and storage_path is not null order by created_at limit 1) a on true
      where m.channel = 'call' and m.direction = 'in' and m.person_id is null
        and not exists (select 1 from spiral.profiles t where t.cell_phone = m.from_address)
      order by m.created_at desc limit $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: r.id,
    from: /^\+\d+$/.test(r.from_address) ? fmtPhone(r.from_address) : "Hidden number",
    at: new Date(r.at).toISOString(),
    result: r.call_result,
    seconds: r.call_seconds ?? 0,
    voicemail: r.att_id ? { id: r.att_id, name: r.filename ?? "Voicemail.mp3" } : null,
  }));
}

/** Twilio says a recording is ready: queue it to be kept (once, by its id). */
export async function recordingReady(db: Tx, p: { messageId: string; recordingSid: string; kind: "call" | "voicemail"; status: string | null; duration: string | null }): Promise<boolean> {
  if (p.status !== "completed" || !/^RE[0-9a-f]{32}$/.test(p.recordingSid)) return false;
  const rows = await db.query(
    `insert into spiral.call_recordings (recording_sid, message_id, kind, duration_secs) select $1, id, $3, $4 from spiral.messages where id = $2 and channel = 'call'
     on conflict (recording_sid) do nothing returning recording_sid`,
    [p.recordingSid, p.messageId, p.kind, seconds(p.duration)],
  );
  return rows.length > 0;
}

// ---- out -----------------------------------------------------------------------------------

export type CallPermission = { ok: true; to: string; cell: string } | { ok: false; error: string };

/** May this person on the team call this lead through Spiral NY's number now? */
export async function mayCall(db: Tx, o: { personId: string; userId: string; mode: SendMode; envAllowlist: string | undefined }): Promise<CallPermission> {
  const [lead] = await db.query<{ phone: string | null; removed_at: Date | null }>("select phone, removed_at from spiral.people where id = $1", [o.personId]);
  if (!lead) return { ok: false, error: "That lead doesn't exist." };
  if (lead.removed_at) return { ok: false, error: "This lead was removed from Leads." };
  const to = toE164(lead.phone);
  if (!to) return { ok: false, error: "They have no phone number Spiral OS can call." };
  // Their "do not call" (from HighLevel, or set by the team) holds for calls made by hand too.
  const [dnc] = await db.query<{ reason: SuppressionReason }>("select reason from spiral.suppressions where channel = 'call' and address = $1", [to]);
  if (dnc) return { ok: false, error: `They asked not to be called (${SUPPRESSION_LABELS[dnc.reason]}). Marcel or OpsLabs can lift it in Settings, Opt-outs, if they ask for a call.` };
  const [me] = await db.query<{ cell_phone: string | null }>("select cell_phone from spiral.profiles where user_id = $1", [o.userId]);
  if (!me?.cell_phone) return { ok: false, error: "Add your cell in Settings first: Spiral OS rings it, then connects you." };
  if (o.mode === "outbox") return { ok: false, error: "Calling leads is switched off here (it follows the Texts switch in Settings)." };
  if (o.mode === "allowlist" && !(await allowlist(db, o.envAllowlist, await readSettings(db))).has(to))
    return { ok: false, error: "Test mode: only the team's own numbers and the test list can be called." };
  return { ok: true, to, cell: me.cell_phone };
}

export async function createOutboundCall(db: Tx, o: { personId: string; userId: string; to: string; from: string }): Promise<string> {
  const [row] = await db.query<{ id: string }>(
    `insert into spiral.messages (person_id, channel, direction, status, purpose, from_address, to_address, body_text, snippet, provider, sender_id, call_state)
     values ($1, 'call', 'out', 'sending', 'conversation', $2, $3, '', 'Call', 'twilio', $4, 'calling_you') returning id`,
    [o.personId, o.from, o.to, o.userId],
  );
  return row.id;
}

/** Twilio took the call (its sid), or refused it (nothing rang). */
export async function outboundPlaced(db: Tx, messageId: string, r: { sid: string } | { error: string }) {
  if ("sid" in r) await db.query("update spiral.messages set status = 'sent', provider_id = $2, sent_at = now(), updated_at = now() where id = $1", [messageId, r.sid]);
  else await db.query("update spiral.messages set status = 'failed', error = $2, call_result = 'failed', call_state = 'ended', updated_at = now() where id = $1", [messageId, r.error.slice(0, 300)]);
}

/**
 * The first leg (the team member's cell) changed. Before they answer it's "calling you"; if their
 * phone never answers, the call ends without ringing the lead.
 */
export async function outboundStatus(db: Tx, messageId: string, p: { status: string | null }) {
  const s = p.status ?? "";
  if (s === "in-progress") await db.query("update spiral.messages set call_state = 'calling_them', updated_at = now() where id = $1 and call_state = 'calling_you'", [messageId]);
  else if (["completed", "busy", "no-answer", "failed", "canceled"].includes(s))
    await db.query(
      // No result yet means the lead was never rung (your phone didn't answer, or 1 wasn't pressed).
      `update spiral.messages set call_state = 'ended', call_result = coalesce(call_result, 'canceled'), updated_at = now() where id = $1 and channel = 'call'`,
      [messageId],
    );
}

/**
 * Calls whose last word from Twilio never came: a caller who hung up during the voicemail greeting
 * is a missed call (and the team hears about it); anything else still "going" after two hours ended.
 */
export async function settleCalls(db: Db, opts: { appUrl: string | null; now?: Date }): Promise<number> {
  const now = opts.now ?? new Date();
  const voicemails = await db.query<{ id: string }>(
    "select id from spiral.messages where channel = 'call' and direction = 'in' and call_state = 'voicemail' and updated_at < $1",
    [new Date(now.getTime() - 5 * 60_000).toISOString()],
  );
  for (const v of voicemails) await voicemailEnded(db, v.id, { duration: "0", appUrl: opts.appUrl });
  const stale = await db.query(
    `update spiral.messages set call_state = 'ended', call_result = coalesce(call_result, 'no_answer'), updated_at = now()
      where channel = 'call' and call_state in ('ringing', 'calling_you', 'calling_them') and updated_at < $1 returning id`,
    [new Date(now.getTime() - 2 * 3600_000).toISOString()],
  );
  return voicemails.length + stale.length;
}
