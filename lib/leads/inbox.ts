/**
 * The Inbox: one conversation per lead (email and texts together, as in HighLevel), newest first.
 * "Needs reply" = the last real message is theirs (an out-of-office doesn't count) and nobody
 * marked it done since. Messages Spiral OS held or canceled aren't conversation.
 */
import type { Db } from "@/lib/db/types";
import type { InboxFilter, InboxRow } from "@/lib/messaging/view";
import type { Channel } from "@/lib/messaging/types";
import { shortMoment } from "./moment";
import { displayName, initials } from "./format";

type Tx = Pick<Db, "query">;

const CONVERSATIONS = `
  with last as (
    select distinct on (m.person_id) m.person_id, m.channel, m.direction, m.snippet, m.subject,
           coalesce(m.sent_at, m.created_at) as at
      from spiral.messages m
     where m.person_id is not null and m.purpose not in ('alert', 'test') and m.channel in ('email', 'sms')
       and m.status not in ('held', 'canceled') and not (m.direction = 'in' and m.is_auto_reply)
     order by m.person_id, coalesce(m.sent_at, m.created_at) desc, m.id desc
  ),
  unread as (
    select person_id, count(*)::int as n from spiral.messages
     where direction = 'in' and read_at is null and person_id is not null group by person_id
  )
  select p.id, p.full_name, p.email, p.phone, p.stage, p.assigned_to, coalesce(pr.full_name, pr.email) as assigned_name,
         l.channel, l.direction, l.snippet, l.subject, l.at, coalesce(u.n, 0) as unread,
         (l.direction = 'in' and (cs.done_at is null or cs.done_at < l.at)) as needs_reply,
         (cs.done_at is not null and cs.done_at >= l.at) as done
    from last l
    join spiral.people p on p.id = l.person_id and p.removed_at is null and p.origin <> 'lead_sheet'
    left join spiral.profiles pr on pr.user_id = p.assigned_to
    left join unread u on u.person_id = p.id
    left join spiral.conversation_state cs on cs.person_id = p.id`;

type Row = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  stage: string;
  assigned_to: string | null;
  assigned_name: string | null;
  channel: Channel;
  direction: "in" | "out";
  snippet: string | null;
  subject: string | null;
  at: Date | string;
  unread: number;
  needs_reply: boolean;
  done: boolean;
};

const FILTER_SQL: Record<InboxFilter, string> = {
  open: "needs_reply",
  unread: "unread > 0",
  all: "true",
  done: "done",
};

export type InboxData = { rows: InboxRow[]; counts: Record<InboxFilter, number>; total: number };

export async function readInbox(
  db: Tx,
  viewerId: string,
  opts: { filter: InboxFilter; mine: boolean; q: string; limit: number; timeZone: string; now: Date },
): Promise<InboxData> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (opts.mine) {
    params.push(viewerId);
    where.push(`assigned_to = $${params.length}::uuid`);
  }
  const q = opts.q.trim();
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const like = `$${params.length}`;
    const digits = q.replace(/\D/g, "");
    let phone = "";
    if (digits.length >= 3) {
      params.push(`%${digits}%`);
      phone = ` or phone like $${params.length}`;
    }
    where.push(`(full_name ilike ${like} or email ilike ${like} or snippet ilike ${like} or subject ilike ${like}${phone})`);
  }
  const base = where.length ? where.join(" and ") : "true";
  params.push(opts.limit);
  const [rows, [counts]] = await Promise.all([
    db.query<Row>(
      `select * from (${CONVERSATIONS}) c where ${base} and ${FILTER_SQL[opts.filter]} order by at desc, id limit $${params.length}`,
      params,
    ),
    db.query<Record<InboxFilter, number>>(
      `select count(*) filter (where needs_reply)::int as open, count(*) filter (where unread > 0)::int as unread,
              count(*)::int as all, count(*) filter (where done)::int as done
         from (${CONVERSATIONS}) c where ${base}`,
      params.slice(0, -1),
    ),
  ]);
  return {
    rows: rows.map((r) => {
      const name = displayName(r);
      const at = new Date(r.at);
      return {
        personId: r.id,
        name,
        // A lead known only by a number or address has no initials to show.
        initials: r.full_name ? initials(r.full_name) : "",
        channel: r.channel,
        direction: r.direction,
        snippet: r.snippet || r.subject || (r.channel === "sms" ? "A picture" : "(no text)"),
        at: at.toISOString(),
        when: shortMoment(at, opts.timeZone, opts.now),
        unread: r.unread,
        needsReply: r.needs_reply,
        done: r.done,
        assigned: r.assigned_to ? { id: r.assigned_to, name: r.assigned_name ?? "A former teammate" } : null,
        stage: r.stage,
      };
    }),
    counts,
    total: counts.all,
  };
}

/** How many leads have something unread (the sidebar's badge). */
export async function unreadConversations(db: Tx): Promise<number> {
  const [row] = await db.query<{ n: number }>(
    `select count(distinct m.person_id)::int as n from spiral.messages m
       join spiral.people p on p.id = m.person_id and p.removed_at is null and p.origin <> 'lead_sheet'
      where m.direction = 'in' and m.read_at is null`,
  );
  return row?.n ?? 0;
}
