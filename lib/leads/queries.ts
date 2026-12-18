import "server-only";
import { connection } from "next/server";
import { todayIn } from "@/lib/analytics/range";
import { getDb } from "@/lib/db";
import type { Db } from "@/lib/db/types";
import { env } from "@/lib/env";
import { readMarker } from "@/lib/sync/lease";
import { wallTime } from "@/lib/time";
import { searchDigits } from "@/lib/phone";
import { automationsByTag, personRuns, type PersonRun } from "@/lib/automations/queries";
import { momentIn } from "./moment";
import { connections } from "@/lib/messaging/server";
import { ceilingFrom } from "@/lib/messaging/settings";
import type { Conversation } from "@/lib/messaging/view";
import { allTags, readConversation } from "./messaging";
import { leadFields, type LeadField } from "./custom-fields";
import { attentionSql, LAST_MESSAGE_JOINS, LAST_MESSAGE_SELECT, lastMessageOf, NEEDS_REPLY_SQL, unreadConversations, type LastMessageRow } from "./attention";
import { daysBetween, dayLabel, displayName, dueLabel, momentLabel } from "./format";
import { buildHistory, type EventRow, type FormRow, type HighLevelFormRow, type InstantlyRow, type MessageRow } from "./history";
import {
  leadSource,
  STAGES,
  type AppointmentItem,
  type BoardData,
  type FileItem,
  type Filters,
  type Headline,
  type LeadCard,
  type LeadRecord,
  type ListData,
  type ListSort,
  type NextTask,
  type NoteItem,
  type Person,
  type Stage,
  type TagChoice,
  type TaskItem,
} from "./types";

/**
 * Leads is read fresh on every request (several people edit it at once), never from a cache.
 * Each entry point awaits connection() first, so nothing here is prerendered at build time.
 */

/** People who are on the board: came in through a form, added by hand or imported; not removed. */
const ON_BOARD = "p.removed_at is null and p.origin <> 'lead_sheet'";

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);

function dueOf(dueOn: string | null, today: string, dueTime: string | null = null, nowTime: string | null = null): NextTask["due"] {
  if (!dueOn) return "none";
  if (dueOn === today && dueTime && nowTime && dueTime.slice(0, 5) <= nowTime) return "overdue";
  return dueOn < today ? "overdue" : dueOn === today ? "today" : "later";
}

/** The time now on New York's clock, "16:05" (to tell a task due at 9 AM today is overdue at noon). */
const nowTimeIn = (tz: string, now: Date) => {
  const w = wallTime(tz, now);
  return `${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
};

type CardRow = LastMessageRow & {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  stage: Stage;
  plan: LeadCard["plan"];
  source: string;
  state: LeadCard["state"];
  assigned_to: string | null;
  assigned_name: string | null;
  stage_changed_at: Date | string;
  first_seen_at: Date | string;
  last_contacted_at: Date | string | null;
  task_title: string | null;
  task_due: string | null;
  task_time: string | null;
  stage_known?: boolean;
};



/** Today in New York and the time zone: what every date on a card is worded against. */
export type Clock = { today: string; tz: string; now?: Date; viewerId?: string };
const clock = (): Clock => ({ today: todayIn(env().TIMEZONE), tz: env().TIMEZONE, now: new Date() });

function toCard(r: CardRow, { today, tz, now, viewerId }: Clock): LeadCard {
  const day = (v: Date | string) => todayIn(tz, new Date(v));
  const nowTime = nowTimeIn(tz, now ?? new Date());
  const time = r.task_time ? r.task_time.slice(0, 5) : null;
  return {
    id: r.id,
    name: displayName(r),
    email: r.email,
    phone: r.phone,
    stage: r.stage,
    plan: r.plan,
    source: leadSource(r.source),
    state: r.state,
    assigned: r.assigned_to ? { id: r.assigned_to, name: r.assigned_name ?? "A former teammate" } : null,
    stageChangedAt: iso(r.stage_changed_at)!,
    daysInStage: Math.max(0, daysBetween(day(r.stage_changed_at), today)),
    stageChangedLabel: dayLabel(day(r.stage_changed_at), today),
    stageKnown: r.stage_known ?? true,
    firstSeenAt: iso(r.first_seen_at)!,
    firstSeenLabel: dayLabel(day(r.first_seen_at), today, { weekday: false }),
    lastContactedAt: iso(r.last_contacted_at),
    lastContactedLabel: r.last_contacted_at ? dayLabel(day(r.last_contacted_at), today) : null,
    nextTask: r.task_title
      ? { title: r.task_title, dueOn: r.task_due, dueTime: time, due: dueOf(r.task_due, today, time, nowTime), label: dueLabel(r.task_due, today, time, nowTime) }
      : null,
    lastMessage: lastMessageOf(r, tz, now ?? new Date(), viewerId),
    unread: r.unread ?? 0,
  };
}

/**
 * Whether a lead's stage date means something (`LeadCard.stageKnown`): someone moved it, or it's when
 * they came in. HighLevel's import dates every imported lead's stage to the import itself, so one
 * nobody has moved since isn't known.
 */
const STAGE_KNOWN = `(p.origin <> 'highlevel' or exists (select 1 from spiral.lead_events se where se.person_id = p.id and se.kind = 'stage'))`;

const CARD_SELECT = `
  p.id, p.full_name, p.email, p.phone, p.stage, p.plan, p.source, p.state, p.assigned_to,
  coalesce(pr.full_name, pr.email) as assigned_name,
  p.stage_changed_at, p.first_seen_at, p.last_contacted_at,
  ${STAGE_KNOWN} as stage_known,
  t.title as task_title, t.due_on::text as task_due, t.due_time::text as task_time,
  ${LAST_MESSAGE_SELECT}`;

const CARD_JOINS = `
  left join spiral.profiles pr on pr.user_id = p.assigned_to
  left join lateral (
    select title, due_on, due_time from spiral.lead_tasks
     where person_id = p.id and done_at is null
     order by due_on nulls last, due_time nulls last, created_at limit 1
  ) t on true
  ${LAST_MESSAGE_JOINS}`;

/** What the chips need to know: when Leads went live, and New York's date. */
export type Context = { liveAt: string; today: string };

async function contextOf(db: Pick<Db, "query">, today: string): Promise<Context> {
  return { liveAt: (await readMarker(db, "leads_live_at")) ?? new Date().toISOString(), today };
}

/** The WHERE clause for the filters, with its parameters (numbered from `start`). */
function filterSql(f: Filters, viewerId: string, ctx: Context, start = 1): { where: string; params: unknown[] } {
  const parts = [ON_BOARD];
  const params: unknown[] = [];
  const add = (sql: (n: string) => string, value: unknown) => {
    params.push(value);
    parts.push(sql(`$${start + params.length - 1}`));
  };
  const q = f.q.trim();
  if (q) {
    const digits = searchDigits(q);
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const like = `$${start + params.length - 1}`;
    if (digits) {
      params.push(`%${digits}%`);
      parts.push(`(p.full_name ilike ${like} or p.email ilike ${like} or p.phone like $${start + params.length - 1})`);
    } else {
      parts.push(`(p.full_name ilike ${like} or p.email ilike ${like})`);
    }
  }
  if (f.stage) add((n) => `p.stage = ${n}`, f.stage);
  if (f.plan) add((n) => `p.plan = ${n}`, f.plan);
  if (f.source) {
    if (f.source === "unknown") parts.push("p.source not in ('google', 'cold_email', 'referral')");
    else add((n) => `p.source = ${n}`, f.source);
  }
  if (f.state) add((n) => `p.state = ${n}`, f.state);
  if (f.origin) add((n) => `p.origin = ${n}`, f.origin);
  if (f.tag)
    add(
      (n) => `exists (select 1 from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = p.id and lower(t.name) = lower(${n}))`,
      f.tag,
    );
  if (f.assigned === "none") parts.push("p.assigned_to is null");
  else if (f.assigned === "me") add((n) => `p.assigned_to = ${n}::uuid`, viewerId);
  else if (f.assigned) add((n) => `p.assigned_to = ${n}::uuid`, f.assigned);
  if (f.show)
    parts.push(
      attentionSql(
        f.show,
        (value) => {
          params.push(value);
          return `$${start + params.length - 1}`;
        },
        ctx,
      ),
    );
  return { where: parts.join(" and "), params };
}

/**
 * The newest in a closed stage (Signed, Not interested) before "Show all": the board shows 6 where
 * the two share a column, all of them where each has its own (from 1800 wide).
 */
export const CLOSED_COLUMN_CARDS = 30;

/** Leads per stage for the filters (a stage filter itself doesn't apply: every stage is counted). */
export async function stageCounts(filters: Filters, viewerId: string): Promise<Record<Stage, number>> {
  await connection();
  const db = await getDb();
  return countByStage(db, filters, viewerId, await contextOf(db, clock().today));
}

export async function countByStage(db: Pick<Db, "query">, filters: Filters, viewerId: string, ctx: Context): Promise<Record<Stage, number>> {
  const { where, params } = filterSql({ ...filters, stage: null }, viewerId, ctx, 1);
  const rows = await db.query<{ stage: Stage; n: number }>(
    `select p.stage, count(*)::int as n from spiral.people p where ${where} group by p.stage`,
    params,
  );
  const counts = Object.fromEntries(STAGES.map((s) => [s.key, 0])) as Record<Stage, number>;
  for (const r of rows) counts[r.stage] = r.n;
  return counts;
}

export async function boardData(filters: Filters, viewerId: string, limit: number): Promise<BoardData> {
  await connection();
  return readBoard(await getDb(), filters, viewerId, limit, clock());
}

/**
 * The board from a given database (tests use this directly). The newest cards of each stage are
 * picked first, so the last-message and task lookups run only for the cards that are shown.
 */
export async function readBoard(db: Pick<Db, "query">, filters: Filters, viewerId: string, limit: number, c: Clock): Promise<BoardData> {
  const ctx = await contextOf(db, c.today);
  // The board always shows every stage, so a stage filter doesn't apply here.
  const unstaged = { ...filters, stage: null };
  const { where, params } = filterSql(unstaged, viewerId, ctx, 3);
  const [counts, rows] = await Promise.all([
    countByStage(db, unstaged, viewerId, ctx),
    db.query<CardRow>(
      // Signed and Not interested show only their first rows: a reply nobody has read goes first
      // there, so an agent's question is never below the cut.
      `with shown as (
         select id, rn from (
           select p.id, p.stage,
                  row_number() over (
                    partition by p.stage
                    order by (p.stage in ('signed', 'not_interested')
                              and exists (select 1 from spiral.messages u where u.person_id = p.id and u.direction = 'in' and u.read_at is null)) desc,
                             p.stage_changed_at desc, p.id) as rn
             from spiral.people p
            where ${where}
         ) x
         where rn <= case when stage in ('signed', 'not_interested') then $1::int else $2::int end
       )
       select ${CARD_SELECT}
         from shown s join spiral.people p on p.id = s.id ${CARD_JOINS}
        order by s.rn`,
      [CLOSED_COLUMN_CARDS, limit, ...params],
    ),
  ]);
  const result: BoardData = {
    counts,
    cards: Object.fromEntries(STAGES.map((s) => [s.key, []])) as unknown as Record<Stage, LeadCard[]>,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
  };
  for (const r of rows) result.cards[r.stage].push(toCard(r, { ...c, viewerId }));
  return result;
}

const LIST_ORDER: Record<ListSort, string> = {
  newest: "p.first_seen_at desc, p.id",
  // The earliest open task's day and time (one with no time counts at the day's end, as its label does).
  due: `(select t.due_on + coalesce(t.due_time, time '23:59:59') from spiral.lead_tasks t
          where t.person_id = p.id and t.done_at is null and t.due_on is not null order by 1 limit 1) asc nulls last, p.first_seen_at desc, p.id`,
  // Stages someone moved (or set when they came in) first, the newest first; then the leads whose only
  // stage date is HighLevel's import, which says nothing about when they moved.
  moved: `${STAGE_KNOWN} desc, p.stage_changed_at desc, p.id`,
  // Who has waited longest for the team: never contacted (the oldest first), then the longest since
  // the last contact. Signed and Not interested wait for nobody, so they follow the open stages.
  contact: "(p.stage in ('signed', 'not_interested')), p.last_contacted_at asc nulls first, p.first_seen_at, p.id",
  // Leads with a name, A to Z; then those known only by an email, then only by a number.
  name: "(nullif(btrim(p.full_name), '') is null), (p.email is null), lower(coalesce(nullif(btrim(p.full_name), ''), p.email, p.phone)) asc, p.id",
};

export async function listData(filters: Filters, viewerId: string, sort: ListSort, limit: number): Promise<ListData> {
  await connection();
  return readList(await getDb(), filters, viewerId, sort, limit, clock());
}

/** The list from a given database (tests use this directly). Lookups run only for the rows shown. */
export async function readList(db: Pick<Db, "query">, filters: Filters, viewerId: string, sort: ListSort, limit: number, c: Clock): Promise<ListData> {
  const ctx = await contextOf(db, c.today);
  const { where, params } = filterSql(filters, viewerId, ctx, 2);
  const [[count], rows] = await Promise.all([
    db.query<{ n: number }>(`select count(*)::int as n from spiral.people p where ${filterSql(filters, viewerId, ctx, 1).where}`, params),
    db.query<CardRow>(
      `with shown as (select p.id from spiral.people p where ${where} order by ${LIST_ORDER[sort]} limit $1)
       select ${CARD_SELECT} from shown s join spiral.people p on p.id = s.id ${CARD_JOINS} order by ${LIST_ORDER[sort]}`,
      [limit, ...params],
    ),
  ]);
  return { rows: rows.map((r) => toCard(r, { ...c, viewerId })), total: count?.n ?? 0 };
}

/** At most this many leads are chosen by "Choose all that match" (bulk changes go one lead at a time). */
export const MATCHING_CAP = 2000;

/** Every lead the list's filters match, in the list's order (for bulk changes to all of them). */
export async function matchingLeads(
  db: Pick<Db, "query">,
  filters: Filters,
  viewerId: string,
  sort: ListSort,
): Promise<{ id: string; name: string; stage: Stage; assignedId: string | null }[]> {
  const ctx = await contextOf(db, todayIn(env().TIMEZONE));
  const { where, params } = filterSql(filters, viewerId, ctx, 2);
  const rows = await db.query<{ id: string; name: string; stage: Stage; assigned_to: string | null }>(
    `select p.id, coalesce(p.full_name, p.email, p.phone, '') as name, p.stage, p.assigned_to from spiral.people p
      where ${where} order by ${LIST_ORDER[sort]} limit $1`,
    [MATCHING_CAP, ...params],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, stage: r.stage, assignedId: r.assigned_to }));
}

/** The numbers in the band at the top of the page (never filtered). */
export async function headline(): Promise<Headline> {
  await connection();
  const db = await getDb();
  const tz = env().TIMEZONE;
  const today = todayIn(tz);
  const monthStart = `${today.slice(0, 7)}-01`;
  const liveAt = (await readMarker(db, "leads_live_at")) ?? new Date().toISOString();
  const [[n], stages] = await Promise.all([
    db.query<{ waiting: number; due: number; overdue: number; unread: number; needs_reply: number; signed_month: number }>(
      `select
         (select count(*)::int from spiral.people p
           where ${ON_BOARD} and p.stage = 'new' and p.first_contacted_at is null and p.first_seen_at >= $1::timestamptz) as waiting,
         (select count(*)::int from spiral.people p
           where ${ON_BOARD} and exists (select 1 from spiral.lead_tasks t where t.person_id = p.id and t.done_at is null and t.due_on <= $2::date)) as due,
         (select count(*)::int from spiral.people p
           where ${ON_BOARD} and exists (select 1 from spiral.lead_tasks t where t.person_id = p.id and t.done_at is null
             and (t.due_on < $2::date or (t.due_on = $2::date and t.due_time is not null and t.due_time <= $5::time)))) as overdue,
         (select count(*)::int from spiral.people p
           where ${ON_BOARD} and exists (select 1 from spiral.messages u where u.person_id = p.id and u.direction = 'in' and u.read_at is null)) as unread,
         (select count(*)::int from spiral.people p where ${ON_BOARD} and ${NEEDS_REPLY_SQL}) as needs_reply,
         (select count(*)::int from spiral.people p
           where ${ON_BOARD} and p.stage = 'signed' and (p.stage_changed_at at time zone $4)::date >= $3::date) as signed_month`,
      [liveAt, today, monthStart, tz, nowTimeIn(tz, new Date())],
    ),
    db.query<{ stage: Stage; n: number }>(`select p.stage, count(*)::int as n from spiral.people p where ${ON_BOARD} group by p.stage`),
  ]);
  const open = Object.fromEntries(STAGES.map((s) => [s.key, 0])) as Record<Stage, number>;
  for (const s of stages) open[s.stage] = s.n;
  return {
    waiting: n.waiting,
    since: todayIn(tz, new Date(liveAt)),
    open,
    due: n.due,
    overdue: n.overdue,
    unread: n.unread,
    needsReply: n.needs_reply,
    signedThisMonth: n.signed_month,
    monthStart,
    today,
  };
}

/** The tags someone on the board has (the board's Filters → Tag), A to Z. */
export async function boardTags(): Promise<string[]> {
  await connection();
  const rows = await (await getDb()).query<{ name: string }>(
    `select t.name from spiral.tags t
      where exists (select 1 from spiral.person_tags pt join spiral.people p on p.id = pt.person_id where pt.tag_id = t.id and ${ON_BOARD})
      order by lower(t.name)`,
  );
  return rows.map((r) => r.name);
}

/** People leads can be assigned to: Spiral NY's logins (Marcel and the team). */
export async function teamMembers(): Promise<Person[]> {
  await connection();
  const rows = await (await getDb()).query<{ user_id: string; name: string }>(
    `select user_id, coalesce(full_name, email) as name from spiral.profiles
      where role in ('owner', 'team') order by lower(coalesce(full_name, email))`,
  );
  return rows.map((r) => ({ id: r.user_id, name: r.name }));
}

/** One lead's whole record, or null when it isn't (or never was) on the board. */
export async function leadRecord(id: string, viewerId: string): Promise<LeadRecord | null> {
  await connection();
  return readRecord(await getDb(), id, viewerId, clock());
}

/** The record from a given database (tests use this directly). */
export async function readRecord(db: Db, id: string, viewerId: string, c: Clock): Promise<LeadRecord | null> {
  const { today, tz } = c;
  const moment = (v: Date | string) => momentLabel(new Date(v).toISOString(), tz, today);
  const [person] = await db.query<
    CardRow & {
      license_number: string | null;
      source_detail: string | null;
      origin: string;
      first_contacted_at: Date | string | null;
      removed_at: Date | string | null;
      needs_reply: boolean;
      they_wrote: boolean;
    }
  >(
    `select ${CARD_SELECT}, p.license_number, p.source_detail, p.origin, p.first_contacted_at, p.removed_at, ${NEEDS_REPLY_SQL} as needs_reply,
            exists (select 1 from spiral.messages tw where tw.person_id = p.id and tw.direction = 'in' and not tw.is_auto_reply) as they_wrote
       from spiral.people p ${CARD_JOINS}
      where p.id = $1 and p.origin <> 'lead_sheet'`,
    [id],
  );
  if (!person) return null;

  const [tasks, notes, events, forms, instantly, messages, tags, hlForms, formEntries, appointments, files] = await Promise.all([
    db.query<{
      id: string;
      title: string;
      due_on: string | null;
      due_time: string | null;
      assigned_to: string | null;
      assigned_name: string | null;
      done_at: Date | string | null;
      done_name: string | null;
    }>(
      `select t.id, t.title, t.due_on::text as due_on, t.due_time::text as due_time, t.assigned_to, coalesce(a.full_name, a.email) as assigned_name,
              t.done_at, coalesce(d.full_name, d.email) as done_name
         from spiral.lead_tasks t
         left join spiral.profiles a on a.user_id = t.assigned_to
         left join spiral.profiles d on d.user_id = t.done_by
        where t.person_id = $1
        order by t.done_at is not null, t.due_on nulls last, t.due_time nulls last, t.created_at`,
      [id],
    ),
    db.query<{
      id: string;
      body: string;
      author_id: string | null;
      author: string | null;
      author_name: string | null;
      source: string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `select n.id, n.body, n.author_id, coalesce(a.full_name, a.email) as author, n.author_name, n.source, n.created_at, n.updated_at
         from spiral.lead_notes n left join spiral.profiles a on a.user_id = n.author_id
        where n.person_id = $1 and n.deleted_at is null
        order by n.created_at desc`,
      [id],
    ),
    db.query<EventRow>(
      `select e.id::text as id, e.at, e.actor_id, coalesce(a.full_name, a.email) as actor_name, e.kind, e.data
         from spiral.lead_events e left join spiral.profiles a on a.user_id = e.actor_id
        where e.person_id = $1 order by e.at desc, e.id desc limit 300`,
      [id],
    ),
    db.query<FormRow>(
      `select id::text as id, received_at, form_name, entry_type, plan, amount_cents, page_url
         from spiral.form_entries where person_id = $1 order by received_at desc`,
      [id],
    ),
    person.email
      ? db.query<InstantlyRow>(
          `select il.campaign_id, c.name as campaign_name, il.created_at, il.last_contact_at, il.last_reply_at, il.interest_status
             from spiral.instantly_leads il left join spiral.instantly_campaigns c on c.id = il.campaign_id
            where lower(il.email) = lower($1)`,
          [person.email],
        )
      : Promise.resolve([] as InstantlyRow[]),
    // Messages that reached them or came from them (not ones held, canceled or still waiting).
    db.query<MessageRow>(
      `select m.id, m.channel, m.direction, coalesce(m.sent_at, m.created_at) as at, m.subject, m.sender_id,
              coalesce(a.full_name, a.email) as sender_name, m.purpose, m.provider, m.from_name, m.sent_outside, m.call_seconds, m.call_result
         from spiral.messages m left join spiral.profiles a on a.user_id = m.sender_id
        where m.person_id = $1 and m.purpose not in ('alert', 'test')
          and m.status in ('sent', 'delivered', 'received') and not m.is_auto_reply
        order by coalesce(m.sent_at, m.created_at) desc limit 300`,
      [id],
    ),
    db.query<{ id: string; name: string }>(
      "select t.id, t.name from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = $1 order by lower(t.name)",
      [id],
    ),
    db.query<HighLevelFormRow>("select id, form_name, submitted_at, answers from spiral.highlevel_submissions where person_id = $1 order by submitted_at desc", [id]),
    db.query<HighLevelFormRow>("select id, form_name, created_at as submitted_at, answers from spiral.form_submissions where person_id = $1 order by created_at desc limit 50", [id]),
    db.query<{
      id: string;
      title: string | null;
      calendar: string | null;
      starts_at: Date | string;
      ends_at: Date | string | null;
      status: AppointmentItem["status"];
      location: string | null;
      notes: string | null;
      source: string;
    }>(
      // HighLevel's calendar mirrored Marcel's Google Calendar: when Google has the same meeting, its copy is the one shown.
      `select a.id, a.title, a.calendar, a.starts_at, a.ends_at, a.status, a.location, a.notes, a.source from spiral.appointments a
        where a.person_id = $1
          and not (a.source = 'highlevel' and exists (select 1 from spiral.appointments g where g.source = 'google' and g.person_id = a.person_id
                                                         and abs(extract(epoch from g.starts_at - a.starts_at)) < 60))
        order by a.starts_at desc limit 50`,
      [id],
    ),
    db.query<{ id: string; filename: string; content_type: string; size_bytes: number; label: string | null; created_at: Date | string }>(
      // The same file kept twice (HighLevel had it on two form answers) is listed once: same bytes, same file.
      `select id, filename, content_type, size_bytes, label, created_at from (
         select distinct on (sha256) id, filename, content_type, size_bytes, label, created_at
           from spiral.files where person_id = $1 order by sha256, created_at desc
       ) f order by created_at desc`,
      [id],
    ),
  ]);
  const nowMs = Date.now();

  const actorName = (actorId: string | null, name: string | null) =>
    actorId === null ? "Spiral OS" : actorId === viewerId ? "You" : (name ?? "A former teammate");

  const nowTime = nowTimeIn(tz, c.now ?? new Date());
  const taskItems: TaskItem[] = tasks.map((t) => ({
    id: t.id,
    title: t.title,
    dueOn: t.due_on,
    dueTime: t.due_time ? t.due_time.slice(0, 5) : null,
    due: t.done_at ? "none" : dueOf(t.due_on, today, t.due_time?.slice(0, 5) ?? null, nowTime),
    dueLabel: dueLabel(t.due_on, today, t.due_time?.slice(0, 5) ?? null, nowTime),
    assigned: t.assigned_to ? { id: t.assigned_to, name: t.assigned_name ?? "A former teammate" } : null,
    done: t.done_at ? { at: iso(t.done_at)!, by: t.done_name ?? "Someone", label: moment(t.done_at) } : null,
  }));
  const noteItems: NoteItem[] = notes.map((n) => ({
    id: n.id,
    body: n.body,
    // A note copied from HighLevel is by its HighLevel author (linked to their login when they have one).
    author: n.author_id ? actorName(n.author_id, n.author) : n.source ? (n.author_name ?? "Someone in HighLevel") : actorName(null, null),
    mine: n.author_id === viewerId,
    at: iso(n.created_at)!,
    when: moment(n.created_at),
    edited: new Date(n.updated_at).getTime() - new Date(n.created_at).getTime() > 1000,
    ...(n.source === "highlevel" ? { from: "HighLevel" } : {}),
  }));
  const appointmentItems: AppointmentItem[] = appointments.map((a) => ({
    id: a.id,
    title: a.title?.trim() || "Meeting",
    calendar: a.calendar,
    when: moment(a.starts_at),
    at: iso(a.starts_at)!,
    minutes: a.ends_at ? Math.round((new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60_000) || null : null,
    status: a.status,
    upcoming: new Date(a.starts_at).getTime() > nowMs && a.status !== "canceled",
    location: a.location,
    notes: a.notes,
    from: a.source === "highlevel" ? "HighLevel" : a.source === "google" ? "Google Calendar" : null,
  }));
  const fileItems: FileItem[] = files.map((f) => ({
    id: f.id,
    name: f.filename,
    contentType: f.content_type,
    size: f.size_bytes,
    label: f.label,
    image: /^image\/(jpeg|png|gif|webp)$/.test(f.content_type),
    when: moment(f.created_at),
  }));

  return {
    status: person.removed_at ? "removed" : "ok",
    card: toCard(person, { ...c, viewerId }),
    fullName: person.full_name,
    licenseNumber: person.license_number,
    // "Lead sheet: …" is how the old sheet marked its rows; Leads doesn't use the sheet.
    sourceDetail: person.source_detail && !person.source_detail.startsWith("Lead sheet:") ? person.source_detail : null,
    origin: person.origin,
    firstContactedAt: iso(person.first_contacted_at),
    firstContactedLabel: person.first_contacted_at ? moment(person.first_contacted_at) : null,
    removedAt: iso(person.removed_at),
    needsReply: Boolean(person.needs_reply),
    theyWrote: Boolean(person.they_wrote),
    tasks: taskItems,
    notes: noteItems,
    tags,
    history: buildHistory({ events, forms, instantly, messages, highLevelForms: hlForms, formEntries, appointments, actorName, moment, now: new Date(nowMs) }),
    appointments: appointmentItems,
    files: fileItems,
  };
}

/** One lead's emails and texts, and what the composer may do. */
export async function leadConversation(id: string, viewerId: string): Promise<Conversation | null> {
  await connection();
  const e = env();
  const c = connections();
  return readConversation(await getDb(), id, viewerId, {
    ceiling: ceilingFrom(e),
    connected: { email: c.email.connected, sms: c.sms.connected },
    timeZone: e.TIMEZONE,
    now: new Date(),
  });
}

/** Every tag, for the tag picker (with how many leads have each). */
export async function tagChoices(): Promise<TagChoice[]> {
  await connection();
  return tagChoicesFrom(await getDb());
}

/** Every tag, how many leads have it, and the automations it starts. */
export async function tagChoicesFrom(db: Db): Promise<TagChoice[]> {
  const [tags, starts] = await Promise.all([allTags(db), automationsByTag(db)]);
  return tags.map((t) => ({ ...t, starts: starts.get(t.name).map((a) => ({ name: a.name, mode: a.mode })) }));
}

/** Leads with a reply nobody has opened (the count beside Leads in the sidebar). */
export async function unreadCount(): Promise<number> {
  await connection();
  return unreadConversations(await getDb());
}

/** Automations going on for this lead, with when and what comes next (worded in New York time). */
export async function automationsFor(id: string): Promise<{ active: (PersonRun & { nextLabel: string | null })[]; earlier: number }> {
  await connection();
  const r = await personRuns(await getDb(), id);
  const tz = env().TIMEZONE;
  const now = new Date();
  return { ...r, active: r.active.map((a) => ({ ...a, nextLabel: a.nextAt ? momentIn(new Date(a.nextAt), tz, now) : null })) };
}

/** The custom fields defined in Settings, with this lead's values. */
export async function customFieldsFor(id: string): Promise<LeadField[]> {
  await connection();
  return leadFields(await getDb(), id);
}

/** A row of the spreadsheet a list exports. */
export type ExportRow = {
  full_name: string | null;
  email: string | null;
  phone: string | null;
  stage: Stage;
  plan: string | null;
  source: string | null;
  state: string | null;
  assigned: string | null;
  first_seen_at: Date | string | null;
  last_contacted_at: Date | string | null;
  stage_changed_at: Date | string | null;
  tags: string | null;
};

/**
 * The leads a list shows (its filters and order, every page of it, up to 10,000), or just the ones
 * chosen, for a spreadsheet. Only leads on the board.
 */
export async function exportRows(db: Pick<Db, "query">, o: { filters: Filters; sort: ListSort; ids: string[] | null }, viewerId: string): Promise<ExportRow[]> {
  const columns = `p.full_name, p.email, p.phone, p.stage, p.plan, p.source, p.state, coalesce(a.full_name, a.email) as assigned,
            p.first_seen_at, p.last_contacted_at, p.stage_changed_at,
            (select string_agg(t.name, '; ' order by lower(t.name)) from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = p.id) as tags
       from spiral.people p left join spiral.profiles a on a.user_id = p.assigned_to`;
  if (o.ids) {
    return db.query<ExportRow>(`select ${columns} where ${ON_BOARD} and p.id = any($2::uuid[]) order by ${LIST_ORDER[o.sort]} limit $1`, [10_000, o.ids]);
  }
  const ctx = await contextOf(db, todayIn(env().TIMEZONE));
  const { where, params } = filterSql(o.filters, viewerId, ctx, 2);
  return db.query<ExportRow>(`select ${columns} where ${where} order by ${LIST_ORDER[o.sort]} limit $1`, [10_000, ...params]);
}
