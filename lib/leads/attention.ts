/**
 * What needs the team, on the board itself (there's no separate Inbox): each card's last message and
 * whether a reply is unread, the chips above the board (new leads nobody has contacted, unread
 * replies, tasks due) and the count beside Leads in the sidebar. Plain SQL fragments over `p`
 * (spiral.people), so the board, the list and the counts all ask the same question.
 */
import type { Db } from "@/lib/db/types";
import type { Channel } from "@/lib/messaging/types";
import { shortMoment } from "./moment";

type Tx = Pick<Db, "query">;

export const ATTENTION = ["waiting", "unread", "due"] as const;
export type Attention = (typeof ATTENTION)[number];

/** A message that is part of the conversation: not a team alert or a test, not held back, not an out-of-office. */
const IN_CONVERSATION = `m.purpose not in ('alert', 'test') and m.status not in ('held', 'canceled') and not (m.direction = 'in' and m.is_auto_reply)`;

/** An inbound message nobody has opened yet. */
const UNREAD = `u.direction = 'in' and u.read_at is null`;

/** Each card's last message and its unread count (only ever run on the cards being shown). */
export const LAST_MESSAGE_JOINS = `
  left join lateral (
    select m.channel as lm_channel, m.direction as lm_direction, m.snippet as lm_snippet, m.subject as lm_subject,
           m.call_result as lm_call_result, coalesce(m.sent_at, m.created_at) as lm_at
      from spiral.messages m
     where m.person_id = p.id and m.channel in ('email', 'sms', 'call') and ${IN_CONVERSATION}
     order by coalesce(m.sent_at, m.created_at) desc, m.id desc
     limit 1
  ) lm on true
  left join lateral (
    select count(*)::int as unread from spiral.messages u where u.person_id = p.id and ${UNREAD}
  ) un on true`;

export const LAST_MESSAGE_SELECT = `lm.lm_channel, lm.lm_direction, lm.lm_snippet, lm.lm_subject, lm.lm_call_result, lm.lm_at, coalesce(un.unread, 0) as unread`;

export type LastMessageRow = {
  lm_channel: Channel | "call" | null;
  lm_direction: "in" | "out" | null;
  lm_snippet: string | null;
  lm_subject: string | null;
  lm_call_result: string | null;
  lm_at: Date | string | null;
  unread: number;
};

export type LastMessage = {
  channel: Channel | "call";
  direction: "in" | "out";
  /** What the card shows: the words, or what happened on a call. */
  text: string;
  at: string;
  /** "2:15 PM", "Tue", "Nov 28". */
  when: string;
};

/** The card's one line about the conversation. */
export function lastMessageOf(r: LastMessageRow, timeZone: string, now: Date): LastMessage | null {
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
  } else {
    text = (r.lm_snippet || r.lm_subject || (r.lm_channel === "sms" ? "A picture" : "An email with no text")).replace(/\s+/g, " ").trim();
  }
  return { channel: r.lm_channel, direction: r.lm_direction, text, at: at.toISOString(), when: shortMoment(at, timeZone, now) };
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
    case "due":
      return `exists (select 1 from spiral.lead_tasks t where t.person_id = p.id and t.done_at is null and t.due_on <= ${param(ctx.today)}::date)`;
  }
}

/** How many leads have a reply nobody has opened (the count beside Leads in the sidebar). */
export async function unreadConversations(db: Tx): Promise<number> {
  const [row] = await db.query<{ n: number }>(
    `select count(distinct u.person_id)::int as n from spiral.messages u
       join spiral.people p on p.id = u.person_id and p.removed_at is null and p.origin <> 'lead_sheet'
      where ${UNREAD}`,
  );
  return row?.n ?? 0;
}
