/**
 * Leads' conversations: reading a lead's emails and texts (and what the composer needs), and every
 * change the team makes there: send, schedule, cancel, send again, mark read or done, tags and
 * opt-outs. Each change runs in one transaction; sending itself happens after it commits (the
 * caller sends a "send now" message straight away, see lib/messaging/server.ts sendNow).
 */
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { cantText, formatE164, toE164 } from "@/lib/phone";
import { clockLabel, wallTime } from "@/lib/time";
import { momentIn } from "./moment";
export { momentIn, nextMorning } from "./moment";
import { quietUntil } from "@/lib/messaging/gate";
import { theirZones } from "@/lib/messaging/phone-zones";
import { queueMessage, suppress } from "@/lib/messaging/outbox";
import { unsuppress } from "@/lib/messaging/inbound";
import { emailWords } from "@/lib/messaging/conversation-format";
import { escapeHtml, htmlToText, merge, newPart, personalEmailHtml, personalEmailText, type MergeContext } from "@/lib/messaging/render";
import { effectiveModes, readSettings, type Ceiling } from "@/lib/messaging/settings";
import { SMS_MAX_CHARS } from "@/lib/messaging/sms";
import { liftProblem, SUPPRESSION_LABELS, type Channel, type MessageStatus, type Purpose, type SuppressionReason } from "@/lib/messaging/types";
import type { CallResult, CallState, ChannelInfo, ComposerInfo, ComposerTemplate, Conversation, ConversationMessage, StatusTone } from "@/lib/messaging/view";
import { dayLabel } from "./format";
import type { ActionResult, Plan } from "./types";
import { todayIn } from "@/lib/analytics/range";

type Tx = Pick<Db, "query">;

const ON_BOARD = "removed_at is null and origin <> 'lead_sheet'";
const NOT_ON_BOARD = { ok: false as const, error: "This lead isn't on the board any more. Refresh to see the latest." };

/** Everything about the server a send depends on, passed in (tests pass their own). */
export type SendContext = {
  ceiling: Ceiling;
  connected: Record<Channel, boolean>;
  timeZone: string;
  now: Date;
  mailSender: string;
};

const firstName = (name: string | null | undefined) => name?.trim().split(/\s+/)[0] || null;

// ---- Reading ------------------------------------------------------------------------------------

/** Where a message sits in the conversation: when it went (or came), and a scheduled one when it will go. */
const SHOWN_AT = "case when m.status = 'queued' then greatest(m.send_after, m.created_at) else coalesce(m.sent_at, m.created_at) end";

type MessageRow = {
  id: string;
  channel: Channel | "call";
  direction: "in" | "out";
  status: MessageStatus;
  purpose: Purpose;
  provider: string | null;
  from_name: string | null;
  subject: string | null;
  body_text: string | null;
  has_html: boolean;
  sender_id: string | null;
  sender_name: string | null;
  send_after: Date | string;
  created_at: Date | string;
  sent_at: Date | string | null;
  error: string | null;
  error_code: string | null;
  is_auto_reply: boolean;
  sent_outside: boolean;
  read_at: Date | string | null;
  call_seconds: number | null;
  call_result: CallResult | null;
  call_state: CallState | null;
  newsletter: boolean;
};

function statusOf(m: MessageRow, now: Date, timeZone: string): { label: string; tone: StatusTone; note: string | null } {
  if (m.direction === "in") return { label: "", tone: "ok", note: null };
  const sendAfter = new Date(m.send_after);
  switch (m.status) {
    case "queued":
      if (sendAfter.getTime() > now.getTime() + 30_000) {
        return { label: `Scheduled for ${momentIn(sendAfter, timeZone, now)}`, tone: "pending", note: m.error };
      }
      return { label: "Sending…", tone: "pending", note: m.error };
    case "sending":
      return { label: "Sending…", tone: "pending", note: null };
    case "sent":
      return { label: "Sent", tone: "ok", note: null };
    case "delivered":
      return { label: "Delivered", tone: "ok", note: null };
    case "failed":
      return { label: m.error_code === "bounced" ? "Bounced" : "Not delivered", tone: "bad", note: m.error };
    case "unknown":
      return {
        label: "Not confirmed",
        tone: "bad",
        note: "Spiral OS couldn't confirm this went out. It may have; check with them before sending it again.",
      };
    case "held":
    case "canceled":
      return { label: "Not sent", tone: "muted", note: m.error };
    default:
      return { label: "", tone: "muted", note: null };
  }
}

/**
 * A lead's emails and texts, oldest first (the latest 200), with what the composer needs. Alerts
 * to the team and test sends aren't part of the conversation.
 */
export async function readConversation(db: Tx, personId: string, viewerId: string, ctx: Omit<SendContext, "mailSender">): Promise<Conversation | null> {
  const [person] = await db.query<{ id: string; full_name: string | null; email: string | null; phone: string | null; plan: Plan | null; removed_at: Date | null; origin: string }>(
    "select id, full_name, email, phone, plan, removed_at, origin from spiral.people where id = $1",
    [personId],
  );
  if (!person || person.origin === "lead_sheet") return null;
  const rows = await db.query<MessageRow>(
    `select * from (
       select m.id, m.channel, m.direction, m.status, m.purpose, m.provider, m.from_name, m.subject, m.body_text,
              (m.body_html is not null) as has_html, m.sender_id, coalesce(pr.full_name, pr.email) as sender_name,
              m.send_after, m.created_at, m.sent_at, m.error, m.error_code, m.is_auto_reply, m.sent_outside, m.read_at, m.call_seconds, m.call_result, m.call_state,
              (m.newsletter_id is not null) as newsletter, ${SHOWN_AT} as shown_at
         from spiral.messages m left join spiral.profiles pr on pr.user_id = m.sender_id
        where m.person_id = $1 and m.purpose not in ('alert', 'test')
        order by ${SHOWN_AT} desc, m.id desc
        limit 200
     ) x order by shown_at, id`,
    [personId],
  );
  const attachments = rows.length
    ? await db.query<{ id: string; message_id: string; filename: string; content_type: string; size_bytes: number }>(
        "select id, message_id, filename, content_type, size_bytes from spiral.message_attachments where message_id = any($1::uuid[]) order by created_at",
        [rows.map((r) => r.id)],
      )
    : [];

  const theirName = firstName(person.full_name) ?? "They";
  // A message held because sending is switched off would only be held again: no "Send again" until it's on.
  const modes = effectiveModes(ctx.ceiling, await readSettings(db));
  const messages: ConversationMessage[] = rows.map((m) => {
    const at = new Date(m.status === "queued" ? m.send_after : (m.sent_at ?? m.created_at));
    const s = statusOf(m, ctx.now, ctx.timeZone);
    // Sent as info@ from Gmail itself (by the team, or a tool sending through it), read back from Sent.
    const fromGmail = m.direction === "out" && m.sent_outside;
    const fromHighLevel = m.provider === "highlevel";
    const automated = m.direction === "out" && (m.purpose === "automated" || m.purpose === "marketing");
    const who =
      m.direction === "in"
        ? theirName
        : m.sender_id
          ? m.sender_id === viewerId
            ? "You"
            : (m.sender_name ?? "A former teammate")
          : fromGmail
            ? (m.from_name ?? "Spiral NY")
            : fromHighLevel
              ? automated
                ? "HighLevel"
                : (m.from_name ?? "Spiral NY")
              : m.newsletter
                ? "Newsletter"
                : "Spiral OS";
    const words = m.direction === "in" && m.channel === "email" ? newPart(m.body_text ?? "") || (m.body_text ?? "") : (m.body_text ?? "");
    const text = m.channel === "email" ? emailWords(words) : words;
    return {
      id: m.id,
      channel: m.channel,
      direction: m.direction,
      status: m.status,
      statusLabel: s.label,
      tone: s.tone,
      note: s.note,
      at: at.toISOString(),
      when: momentIn(at, ctx.timeZone, ctx.now),
      day: dayLabel(wallTime(ctx.timeZone, at).day, todayIn(ctx.timeZone, ctx.now)),
      time: clockLabel(at, ctx.timeZone),
      who,
      via: fromGmail ? "gmail" : fromHighLevel ? "highlevel" : null,
      automated,
      call: m.channel === "call" ? { seconds: m.call_seconds, result: m.call_result, state: m.call_state } : null,
      subject: m.subject,
      text,
      hasFullEmail: m.channel === "email" && m.has_html,
      attachments: attachments
        .filter((a) => a.message_id === m.id)
        .map((a) => ({ id: a.id, filename: a.filename, contentType: a.content_type, size: a.size_bytes })),
      isAutoReply: m.is_auto_reply,
      unread: m.direction === "in" && !m.read_at,
      canResend:
        m.direction === "out" &&
        m.channel !== "call" &&
        !fromHighLevel &&
        ["failed", "unknown", "held"].includes(m.status) &&
        m.error_code !== "bounced" &&
        m.error_code !== "resent" &&
        !(m.status === "held" && modes[m.channel as Channel] !== "live"),
      canCancel: m.direction === "out" && m.status === "queued",
    };
  });

  return { messages, unread: messages.filter((m) => m.unread).length, composer: await composerInfo(db, person, viewerId, ctx) };
}

async function composerInfo(
  db: Tx,
  person: { id: string; full_name: string | null; email: string | null; phone: string | null; plan: Plan | null },
  viewerId: string,
  ctx: Omit<SendContext, "mailSender">,
): Promise<ComposerInfo> {
  const settings = await readSettings(db);
  const modes = effectiveModes(ctx.ceiling, settings);
  const e164 = toE164(person.phone);
  const addresses = [person.email?.toLowerCase(), e164].filter(Boolean) as string[];
  const [sups, templates, [me], [last], [theirs]] = await Promise.all([
    addresses.length
      ? db.query<{ channel: Channel; reason: SuppressionReason; created_at: Date | string }>(
          "select channel, reason, created_at from spiral.suppressions where address = any($1::text[]) and channel in ('email', 'sms')",
          [addresses],
        )
      : Promise.resolve([]),
    db.query<ComposerTemplate>(
      "select id, name, channel, subject, body, format from spiral.message_templates where archived_at is null order by lower(name)",
    ),
    db.query<{ email_signature: string | null; full_name: string | null; email: string | null }>(
      "select email_signature, full_name, email from spiral.profiles where user_id = $1",
      [viewerId],
    ),
    db.query<{ id: string; subject: string | null }>(
      `select id, subject from spiral.messages
        where person_id = $1 and channel = 'email' and thread_key is not null and purpose = 'conversation'
          and (direction = 'in' or status in ('sent', 'delivered'))
        order by coalesce(sent_at, created_at) desc limit 1`,
      [person.id],
    ),
    // Their newest email with a subject (one HighLevel brought over has no thread to reply in): a new
    // email starts as "Re:" of it, so answering them never needs a subject typed.
    db.query<{ subject: string }>(
      `select subject from spiral.messages
        where person_id = $1 and channel = 'email' and direction = 'in' and not is_auto_reply and coalesce(subject, '') <> ''
        order by coalesce(sent_at, created_at) desc limit 1`,
      [person.id],
    ),
  ]);
  const today = todayIn(ctx.timeZone, ctx.now);
  const optOut = (channel: Channel) => {
    const s = sups.find((x) => x.channel === channel);
    return s ? { reason: s.reason, label: SUPPRESSION_LABELS[s.reason], since: dayLabel(todayIn(ctx.timeZone, new Date(s.created_at)), today) } : null;
  };
  const channelInfo = (channel: Channel, address: string | null, missing: string): ChannelInfo => {
    const optedOut = optOut(channel);
    const blocked = !address
      ? missing
      : optedOut
        ? `They opted out of ${channel === "email" ? "emails" : "texts"} ${optedOut.since === "Today" || optedOut.since === "Yesterday" ? optedOut.since.toLowerCase() : `on ${optedOut.since}`} (${optedOut.label}).`
        : modes[channel] !== "outbox" && !ctx.connected[channel]
          ? channel === "email"
            ? "Email isn't connected yet (see Settings)."
            : "Texting isn't connected yet (see Settings)."
          : null;
    return { address: channel === "sms" && address ? formatE164(address) : address, blocked, optedOut, mode: modes[channel], connected: ctx.connected[channel] };
  };
  // Quiet hours are theirs: their number's time zone, else Spiral NY's.
  const until = quietUntil(ctx.now, settings.quietHours, theirZones(e164, ctx.timeZone));
  return {
    personId: person.id,
    firstName: firstName(person.full_name),
    email: channelInfo("email", person.email?.toLowerCase() ?? null, "They have no email address yet. Add one in their details."),
    sms: channelInfo(
      "sms",
      e164,
      `${cantText(person.phone).replace(/^t/, "T")}. ${person.phone ? "Fix it" : "Add one"} in their details.`,
    ),
    paused: settings.paused,
    quietUntil: until ? { at: until.toISOString(), label: momentIn(until, ctx.timeZone, ctx.now) } : null,
    quietHours: settings.quietHours,
    reply: last ? { id: last.id, subject: last.subject ?? "(no subject)" } : null,
    suggestedSubject: theirs ? reSubject(theirs.subject) : null,
    templates,
    signature: me?.email_signature ?? null,
    merge: {
      lead: { full_name: person.full_name, email: person.email, phone: person.phone, plan: person.plan },
      sender: { name: me?.full_name ?? null, email: me?.email ?? null },
    },
    timeZone: ctx.timeZone,
  };
}

// ---- Sending ------------------------------------------------------------------------------------

export type SendInput = {
  id: string;
  channel: Channel;
  subject: string | null;
  body: string;
  templateId: string | null;
  replyToId: string | null;
  sendAt: string | null;
  sendDuringQuietHours: boolean;
};

export type SendResult = ActionResult<{ messageId: string; scheduled: boolean }> & { code?: string; quietUntil?: string; quietLabel?: string };

const reSubject = (s: string) => (/^re:/i.test(s.trim()) ? s.trim() : `Re: ${s.trim()}`);

/**
 * Checks and queues a message a person writes to a lead. Returns the message id; the caller sends
 * it straight away unless it's scheduled.
 */
export async function queueFromComposer(db: Db, actorId: string, input: SendInput, ctx: SendContext): Promise<SendResult> {
  return db.transaction(async (tx): Promise<SendResult> => {
    const [person] = await tx.query<{ id: string; full_name: string | null; email: string | null; phone: string | null; plan: Plan | null }>(
      `select id, full_name, email, phone, plan from spiral.people where id = $1 and ${ON_BOARD} for update`,
      [input.id],
    );
    if (!person) return NOT_ON_BOARD;
    const channel = input.channel;
    const to = channel === "email" ? (person.email?.toLowerCase() ?? null) : toE164(person.phone);
    if (!to) {
      return { ok: false, error: channel === "email" ? "Add their email address first." : person.phone ? "Their number can't get texts." : "Add their mobile number first." };
    }
    const [sup] = await tx.query<{ reason: SuppressionReason }>("select reason from spiral.suppressions where channel = $1 and address = $2", [channel, to]);
    if (sup) {
      return { ok: false, code: "opted_out", error: `They opted out of ${channel === "email" ? "emails" : "texts"} (${SUPPRESSION_LABELS[sup.reason]}). Nothing was sent.` };
    }
    const settings = await readSettings(tx);
    if (settings.paused) return { ok: false, code: "paused", error: "Sending is paused in Settings. Nothing was sent." };
    const mode = effectiveModes(ctx.ceiling, settings)[channel];
    if (mode !== "outbox" && !ctx.connected[channel]) {
      return { ok: false, code: "not_connected", error: channel === "email" ? "Email isn't connected yet." : "Texting isn't connected yet." };
    }

    let sendAfter: Date | null = null;
    if (input.sendAt) {
      sendAfter = new Date(input.sendAt);
      if (Number.isNaN(sendAfter.getTime()) || sendAfter.getTime() < ctx.now.getTime() + 60_000) return { ok: false, error: "Pick a time at least a minute from now." };
      if (sendAfter.getTime() > ctx.now.getTime() + 90 * 86_400_000) return { ok: false, error: "Pick a time within the next 90 days." };
    }
    if (channel === "sms" && !sendAfter && !input.sendDuringQuietHours) {
      const zones = theirZones(to, ctx.timeZone);
      const until = quietUntil(ctx.now, settings.quietHours, zones);
      if (until) {
        // Their clock first; ours beside it when it reads differently (a lead in another time zone).
        const theirs = (at: Date) => clockLabel(at, zones[0]);
        const ours = (at: Date) => (theirs(at) === clockLabel(at, ctx.timeZone) ? "" : ` (${clockLabel(at, ctx.timeZone)} here)`);
        return {
          ok: false,
          code: "quiet",
          error: `It's ${theirs(ctx.now)} for them${ours(ctx.now)}. Texts usually wait until ${theirs(until)}${ours(until)}.`,
          quietUntil: until.toISOString(),
          quietLabel: momentIn(until, ctx.timeZone, ctx.now),
        };
      }
    }

    const [me] = await tx.query<{ full_name: string | null; email: string; email_signature: string | null }>(
      "select full_name, email, email_signature from spiral.profiles where user_id = $1",
      [actorId],
    );
    const mergeCtx: MergeContext = { lead: person, sender: me ? { name: me.full_name, email: me.email } : null };

    let template: ComposerTemplate | null = null;
    if (input.templateId) {
      [template] = await tx.query<ComposerTemplate>(
        "select id, name, channel, subject, body, format from spiral.message_templates where id = $1 and archived_at is null",
        [input.templateId],
      );
      if (!template || template.channel !== channel) return { ok: false, error: "That template isn't available any more." };
    }
    const htmlTemplate = template?.format === "html";
    const source = htmlTemplate ? template!.body : input.body.trim();
    if (!source) return { ok: false, error: "Write something first." };
    const body = merge(source, mergeCtx, htmlTemplate ? escapeHtml : undefined);
    if (!body.ok) return body;

    if (channel === "sms") {
      if (body.text.length > SMS_MAX_CHARS) return { ok: false, error: `Keep a text under ${SMS_MAX_CHARS.toLocaleString("en-US")} characters.` };
      const messageId = await queueMessage(tx, {
        personId: person.id,
        channel,
        purpose: "conversation",
        to,
        bodyText: body.text,
        senderId: actorId,
        sendAfter,
        quietHours: input.sendDuringQuietHours ? "ignore" : "defer",
        templateId: template?.id ?? null,
      });
      return { ok: true, messageId, scheduled: Boolean(sendAfter) };
    }

    let thread: { thread_key: string | null; rfc_message_id: string | null; references_header: string | null; subject: string | null } | undefined;
    if (input.replyToId) {
      [thread] = await tx.query(
        "select thread_key, rfc_message_id, references_header, subject from spiral.messages where id = $1 and person_id = $2 and channel = 'email'",
        [input.replyToId, person.id],
      );
      if (!thread?.thread_key) return { ok: false, error: "That email can't be replied to any more. Start a new one instead." };
    }
    const rawSubject = input.subject?.trim() || (thread ? reSubject(thread.subject ?? "") : "");
    if (!rawSubject) return { ok: false, error: "Add a subject." };
    const subject = merge(rawSubject, mergeCtx);
    if (!subject.ok) return subject;
    const signature = me?.email_signature ?? null;
    const messageId = await queueMessage(tx, {
      personId: person.id,
      channel,
      purpose: "conversation",
      to,
      toName: person.full_name,
      fromAddress: ctx.mailSender,
      fromName: firstName(me?.full_name) ? `${firstName(me?.full_name)} from Spiral NY` : "Spiral NY",
      subject: subject.text,
      bodyText: htmlTemplate ? htmlToText(body.text) : personalEmailText(body.text, signature),
      bodyHtml: htmlTemplate ? body.text : personalEmailHtml(body.text, signature),
      senderId: actorId,
      sendAfter,
      templateId: template?.id ?? null,
      threadKey: thread?.thread_key ?? null,
      inReplyTo: thread?.rfc_message_id ?? null,
      references: thread ? [thread.references_header, thread.rfc_message_id].filter(Boolean).join(" ") || null : null,
    });
    return { ok: true, messageId, scheduled: Boolean(sendAfter) };
  });
}

/** Sends a copy of a message that failed, couldn't be confirmed, or was held (a person chose to). */
export async function queueResend(db: Db, actorId: string, input: { messageId: string }): Promise<SendResult> {
  return db.transaction(async (tx): Promise<SendResult> => {
    const [m] = await tx.query<Record<string, unknown> & { person_id: string; status: MessageStatus; direction: string; error_code: string | null; channel: Channel }>(
      `select m.* from spiral.messages m join spiral.people p on p.id = m.person_id
        where m.id = $1 and p.removed_at is null and p.origin <> 'lead_sheet' for update of m`,
      [input.messageId],
    );
    if (!m) return { ok: false, error: "That message can't be sent again." };
    // Sent again once (a second click, or a teammate at the same moment, finds it already done); and
    // only emails and texts: a call is placed again with Call.
    if (m.error_code === "resent") return { ok: false, error: "That message was already sent again." };
    if (m.channel !== "email" && m.channel !== "sms") return { ok: false, error: "A call can't be sent again: use Call." };
    if (m.direction !== "out" || !["failed", "unknown", "held"].includes(m.status) || m.error_code === "bounced") {
      return { ok: false, error: m.status === "sent" || m.status === "delivered" ? "That message already went out." : "That message can't be sent again." };
    }
    const [sup] = await tx.query("select 1 from spiral.suppressions where channel = $1 and address = $2", [m.channel, m.to_address]);
    if (sup) return { ok: false, code: "opted_out", error: "They've opted out since. Nothing was sent." };
    const messageId = await queueMessage(tx, {
      personId: m.person_id,
      channel: m.channel,
      purpose: m.purpose as Purpose,
      to: m.to_address as string,
      fromAddress: (m.from_address as string | null) ?? null,
      fromName: (m.from_name as string | null) ?? null,
      subject: (m.subject as string | null) ?? null,
      bodyText: m.body_text as string,
      bodyHtml: (m.body_html as string | null) ?? null,
      senderId: actorId,
      quietHours: "defer",
      templateId: (m.template_id as string | null) ?? null,
      threadKey: (m.thread_key as string | null) ?? null,
      inReplyTo: (m.in_reply_to as string | null) ?? null,
      references: (m.references_header as string | null) ?? null,
      // Where their reply goes, and the files it carries (the agreement and W-9): the copy is the same email.
      replyTo: (m.reply_to as string[] | null) ?? null,
    });
    await tx.query(
      `insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, storage_path)
       select $1, filename, content_type, size_bytes, storage_path from spiral.message_attachments
        where message_id = $2 and storage_path is not null order by created_at`,
      [messageId, input.messageId],
    );
    // The old one says what happened to it.
    await tx.query("update spiral.messages set error_code = 'resent', updated_at = now() where id = $1", [input.messageId]);
    return { ok: true, messageId, scheduled: false };
  });
}

/** A message to a lead that hasn't gone out yet (as the conversation offers it; never a team alert or a test). */
export async function cancelScheduled(db: Db, actorId: string, input: { messageId: string }): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [me] = await tx.query<{ name: string }>("select coalesce(full_name, email) as name from spiral.profiles where user_id = $1", [actorId]);
    const rows = await tx.query(
      `update spiral.messages set status = 'canceled', error = $2, error_code = 'canceled_by_hand', updated_at = now()
        where id = $1 and status = 'queued' and direction = 'out' and person_id is not null
          and purpose in ('conversation', 'automated', 'marketing') returning id`,
      [input.messageId, `Canceled by ${me?.name ?? "the team"} before it went out.`],
    );
    return rows.length ? { ok: true } : { ok: false, error: "It already went out, or was canceled." };
  });
}

/** Everything they sent, read by the person looking at it now. */
export async function markRead(db: Db, actorId: string, input: { id: string }): Promise<ActionResult> {
  await db.query(
    "update spiral.messages set read_at = now(), read_by = $2 where person_id = $1 and direction = 'in' and read_at is null",
    [input.id, actorId],
  );
  return { ok: true };
}

/** The conversation: unread again (the latest message they sent), or done / not done. */
export async function markUnread(db: Db, _actorId: string, input: { id: string }): Promise<ActionResult> {
  const rows = await db.query(
    `update spiral.messages set read_at = null, read_by = null where id = (
       select id from spiral.messages where person_id = $1 and direction = 'in' and not is_auto_reply order by created_at desc limit 1
     ) returning id`,
    [input.id],
  );
  return rows.length ? { ok: true } : { ok: false, error: "They haven't written yet." };
}

export async function setDone(db: Db, actorId: string, input: { id: string; done: boolean }): Promise<ActionResult> {
  await db.query(
    `insert into spiral.conversation_state (person_id, done_at, done_by) values ($1, case when $2 then now() end, case when $2 then $3::uuid end)
     on conflict (person_id) do update set done_at = excluded.done_at, done_by = excluded.done_by`,
    [input.id, input.done, actorId],
  );
  return { ok: true };
}

// ---- Tags and opt-outs ---------------------------------------------------------------------------

/** `changed` is false when the lead already had the tag. */
export async function addTag(db: Db, actorId: string, input: { id: string; name: string }): Promise<ActionResult<{ tagId: string; changed: boolean }>> {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, error: "Name the tag." };
  return db.transaction(async (tx) => {
    const [p] = await tx.query(`select id from spiral.people where id = $1 and ${ON_BOARD}`, [input.id]);
    if (!p) return NOT_ON_BOARD;
    let [tag] = await tx.query<{ id: string; name: string }>("select id, name from spiral.tags where lower(name) = lower($1)", [name]);
    if (!tag) {
      [tag] = await tx.query<{ id: string; name: string }>(
        `insert into spiral.tags (name, created_by) values ($1, $2)
         on conflict (lower(name)) do update set name = spiral.tags.name returning id, name`,
        [name, actorId],
      );
    }
    const added = await tx.query(
      "insert into spiral.person_tags (person_id, tag_id, added_by) values ($1, $2, $3) on conflict do nothing returning tag_id",
      [input.id, tag.id, actorId],
    );
    if (added.length) {
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'tag_added', $3::jsonb)", [
        input.id,
        actorId,
        JSON.stringify({ tagId: tag.id, tag: tag.name }),
      ]);
      await emit(tx, { type: "tag.added", personId: input.id, data: { tag: tag.name }, actorId });
    }
    return { ok: true, tagId: tag.id, changed: added.length > 0 };
  });
}

export async function removeTag(db: Db, actorId: string, input: { id: string; tagId: string }): Promise<ActionResult<{ changed: boolean }>> {
  return db.transaction(async (tx) => {
    const [gone] = await tx.query<{ name: string }>(
      `delete from spiral.person_tags pt using spiral.tags t
        where pt.person_id = $1 and pt.tag_id = $2 and t.id = pt.tag_id returning t.name`,
      [input.id, input.tagId],
    );
    if (gone) {
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'tag_removed', $3::jsonb)", [
        input.id,
        actorId,
        JSON.stringify({ tagId: input.tagId, tag: gone.name }),
      ]);
      await emit(tx, { type: "tag.removed", personId: input.id, data: { tag: gone.name }, actorId });
    }
    return { ok: true, changed: Boolean(gone) };
  });
}

export async function personTags(db: Tx, personId: string): Promise<{ id: string; name: string }[]> {
  return db.query("select t.id, t.name from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = $1 order by lower(t.name)", [personId]);
}

export async function allTags(db: Tx): Promise<{ id: string; name: string; people: number }[]> {
  return db.query(
    `select t.id, t.name, count(pt.person_id)::int as people from spiral.tags t left join spiral.person_tags pt on pt.tag_id = t.id
      group by t.id order by lower(t.name)`,
  );
}

/**
 * Opting a lead in or out of email or texts by hand (only Marcel or OpsLabs may opt them back in:
 * the action checks). Twilio keeps its own STOP list: someone who texted STOP gets texts again only
 * by texting START; an unsubscribe or spam report is lifted only once they've asked (`liftProblem`).
 */
export async function setOptOut(
  db: Db,
  actorId: string,
  input: { id: string; channel: Channel; optedOut: boolean; theyAsked?: boolean },
): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [p] = await tx.query<{ email: string | null; phone: string | null }>(`select email, phone from spiral.people where id = $1 and ${ON_BOARD}`, [input.id]);
    if (!p) return NOT_ON_BOARD;
    const address = input.channel === "email" ? (p.email?.toLowerCase() ?? null) : toE164(p.phone);
    if (!address) return { ok: false, error: input.channel === "email" ? "They have no email address." : "They have no number that can get texts." };
    if (input.optedOut) {
      await suppress(tx, { channel: input.channel, address, reason: "by_hand", actorId, personId: input.id });
      return { ok: true };
    }
    const [s] = await tx.query<{ reason: SuppressionReason }>("select reason from spiral.suppressions where channel = $1 and address = $2", [input.channel, address]);
    if (!s) return { ok: true };
    const problem = liftProblem(s.reason, input.theyAsked);
    if (problem) return { ok: false, ...problem };
    await unsuppress(tx, { channel: input.channel, address, actorId, personId: input.id, via: "by_hand" });
    return { ok: true };
  });
}
