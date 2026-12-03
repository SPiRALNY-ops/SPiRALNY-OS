/**
 * What needs the team, on the board itself (there's no separate Inbox): each card's last message and
 * whether a reply is unread, the chips above the board (new leads nobody has contacted, unread
 * replies, conversations waiting on a reply, tasks due) and the count beside Leads in the sidebar. Plain SQL fragments over `p`
 * (spiral.people), so the board, the list and the counts all ask the same question.
 */
import type { Db } from "@/lib/db/types";
import type { Channel } from "@/lib/messaging/types";
import { shortMoment } from "./moment";

type Tx = Pick<Db, "query">;

export const ATTENTION = ["waiting", "unread", "reply", "due"] as const;
export type Attention = (typeof ATTENTION)[number];

/** A message that is part of the conversation: not a team alert or a test, not held back, not an out-of-office. */
const IN_CONVERSATION = `m.purpose not in ('alert', 'test') and m.status not in ('held', 'canceled') and not (m.direction = 'in' and m.is_auto_reply)`;

/**
 * They're waiting on Spiral NY: of their messages and the team's own replies (automated email
 * doesn't answer anyone; a scheduled reply does), the newest is theirs (a missed call or a voicemail
 * counts, an answered call doesn't), and nobody has said "No reply needed" since. HighLevel's history
 * arrives marked done, so only new conversations count.
 */
const NEEDS_REPLY = `coalesce((
  select r.direction = 'in'
         and (r.channel <> 'call' or coalesce(r.call_result, '') in ('no_answer', 'voicemail', 'busy', 'canceled', 'failed'))
         and coalesce(r.sent_at, r.created_at) > coalesce((select cs.done_at from spiral.conversation_state cs where cs.person_id = p.id), '-infinity'::timestamptz)
    from spiral.messages r
   where r.person_id = p.id and r.channel in ('email', 'sms', 'call')
     and r.status not in ('held', 'canceled', 'failed')
     and ((r.direction = 'in' and not r.is_auto_reply)
          -- The team's answer: an email or text, or a call they picked up (a call that never reached them isn't one).
          or (r.direction = 'out' and r.purpose = 'conversation' and (r.channel <> 'call' or r.call_result = 'answered')))
   order by coalesce(r.sent_at, r.created_at) desc, r.id desc
   limit 1), false)`;

/** An inbound message nobody has opened yet. */
const UNREAD = `u.direction = 'in' and u.read_at is null`;

/**
 * Each card's last message and its unread count (only ever run on the cards being shown). A person's
 * own words (theirs or the team's) come before automated email: a card full of HighLevel's
 * automations would say nothing about the conversation.
 */
export const LAST_MESSAGE_JOINS = `
  left join lateral (
    select m.channel as lm_channel, m.direction as lm_direction, m.snippet as lm_snippet, m.subject as lm_subject,
           m.call_result as lm_call_result, coalesce(m.sent_at, m.created_at) as lm_at,
           m.sender_id::text as lm_sender_id, m.purpose as lm_purpose, m.provider as lm_provider, m.from_name as lm_from_name,
           (select coalesce(pr.full_name, pr.email) from spiral.profiles pr where pr.user_id = m.sender_id) as lm_sender_name
      from spiral.messages m
     where m.person_id = p.id and m.channel in ('email', 'sms', 'call') and ${IN_CONVERSATION}
     order by (m.direction = 'out' and m.purpose in ('automated', 'marketing')), coalesce(m.sent_at, m.created_at) desc, m.id desc
     limit 1
  ) lm on true
  left join lateral (
    select count(*)::int as unread from spiral.messages u where u.person_id = p.id and ${UNREAD}
  ) un on true`;

export const LAST_MESSAGE_SELECT = `lm.lm_channel, lm.lm_direction, lm.lm_snippet, lm.lm_subject, lm.lm_call_result, lm.lm_at,
  lm.lm_sender_id, lm.lm_purpose, lm.lm_provider, lm.lm_from_name, lm.lm_sender_name, coalesce(un.unread, 0) as unread`;

export type LastMessageRow = {
  lm_channel: Channel | "call" | null;
  lm_direction: "in" | "out" | null;
  lm_snippet: string | null;
  lm_subject: string | null;
  lm_call_result: string | null;
  lm_at: Date | string | null;
  lm_sender_id?: string | null;
  lm_purpose?: string | null;
  lm_provider?: string | null;
  lm_from_name?: string | null;
  lm_sender_name?: string | null;
  unread: number;
};

export type LastMessage = {
  channel: Channel | "call";
  direction: "in" | "out";
  /** Who wrote ours, said before the words: "You", a teammate's first name, "Spiral NY". Null for theirs, calls and automations. */
  by: string | null;
  /** Sent by an automation (Spiral OS's or HighLevel's): the card shows a mark instead of a name. */
  automated: boolean;
  /** What the card shows: the words, or what happened on a call. */
  text: string;
  at: string;
  /** "2:15 PM", "Tue", "Nov 28". */
  when: string;
};

const firstWord = (s: string | null | undefined) => s?.trim().split(/\s+/)[0] || null;

const isAutomated = (r: LastMessageRow) => r.lm_direction === "out" && (r.lm_purpose === "automated" || r.lm_purpose === "marketing");

/** Who sent one of ours, as the card says it (the same rules as the conversation's own labels). */
function sentBy(r: LastMessageRow, viewerId: string | undefined): string | null {
  if (r.lm_direction !== "out" || r.lm_channel === "call") return null;
  if (isAutomated(r)) return null;
  if (r.lm_sender_id) return r.lm_sender_id === viewerId ? "You" : (firstWord(r.lm_sender_name) ?? "A teammate");
  if (r.lm_provider === "highlevel" || r.lm_provider === "gmail") return firstWord(r.lm_from_name) ?? "Spiral NY";
  return "Automated";
}

/** The card's one line about the conversation. */
export function lastMessageOf(r: LastMessageRow, timeZone: string, now: Date, viewerId?: string): LastMessage | null {
  if (!r.lm_channel || !r.lm_direction || !r.lm_at) return null;
  const at = new Date(r.lm_at);
  let text: string;
  if (r.lm_channel === "call") {
    const missed = r.lm_call_result === "no_answer" || r.lm_call_result === "busy" || r.lm_call_result === "canceled" || r.lm_call_result === "failed";
    text =
      r.lm_direction === "in"
        ? r.lm_call_result === "voicemail"
          ? "Left a voicemail"
          : missed
            ? "Missed call"
            : "Called Spiral NY"
        : missed || r.lm_call_result === "voicemail"
          ? "Called them, no answer"
          : "Called them";
  } else if (isAutomated(r)) {
    // Only automations have written (theirs or HighLevel's): an email by its subject, not its
    // greeting ("Hi , just a quick reminder…" says nothing about the conversation); a text as it is.
    text = (r.lm_channel === "email" ? r.lm_subject || "an email" : r.lm_snippet || "a text").replace(/\s+/g, " ").trim();
  } else {
    text = (r.lm_snippet || r.lm_subject || (r.lm_channel === "sms" ? "A picture" : "An email with no text")).replace(/\s+/g, " ").trim();
  }
  return {
    channel: r.lm_channel,
    direction: r.lm_direction,
    by: sentBy(r, viewerId),
    automated: r.lm_channel !== "call" && isAutomated(r),
    text,
    at: at.toISOString(),
    when: shortMoment(at, timeZone, now),
  };
}

/**
 * The WHERE clause for one of the chips. `liveAt` = when Leads went live (new leads before it were
 * never waiting on Spiral OS); `today` = New York's date, for tasks due.
 */
export function attentionSql(kind: Attention, param: (value: unknown) => string, ctx: { liveAt: string; today: string }): string {
  switch (kind) {
    case "waiting":
      return `(p.stage = 'new' and p.first_contacted_at is null and p.first_seen_at >= ${param(ctx.liveAt)}::timestamptz)`;
    case "unread":
      return `exists (select 1 from spiral.messages u where u.person_id = p.id and ${UNREAD})`;
    case "reply":
      return NEEDS_REPLY;
    case "due":
      return `exists (select 1 from spiral.lead_tasks t where t.person_id = p.id and t.done_at is null and t.due_on <= ${param(ctx.today)}::date)`;
  }
}

/** Whether this lead (`p`) is waiting on a reply: for SQL that already has `p` in scope. */
export const NEEDS_REPLY_SQL = NEEDS_REPLY;

/** How many leads have a reply nobody has opened (the count beside Leads in the sidebar). */
export async function unreadConversations(db: Tx): Promise<number> {
  const [row] = await db.query<{ n: number }>(
    `select count(distinct u.person_id)::int as n from spiral.messages u
       join spiral.people p on p.id = u.person_id and p.removed_at is null and p.origin <> 'lead_sheet'
      where ${UNREAD}`,
  );
  return row?.n ?? 0;
}
