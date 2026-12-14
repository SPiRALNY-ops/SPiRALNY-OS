/**
 * Newsletters in the database: drafts (anyone on the team writes one; Marcel and OpsLabs schedule),
 * who they go to, and how each went. Sending itself is `engine.ts`.
 *
 * Who gets one: people on the board (not removed, not known only from the lead sheet) in the chosen
 * stages, with any of the chosen tags, with an email that isn't opted out, one email per address.
 * Never HighLevel's archive of cold contacts: only people already in Leads.
 */
import type { Db } from "@/lib/db/types";
import type { Stage } from "@/lib/leads/types";
import { hasPostalAddress, NO_POSTAL_ADDRESS, readSettings } from "@/lib/messaging/settings";
import {
  Audience,
  audienceProblems,
  maxAudience,
  NAME_MAX,
  SCHEDULE_DAYS_AHEAD,
  wordsProblems,
  type Draft,
  type NewsletterStatus,
} from "./rules";

type Tx = Pick<Db, "query">;
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

// ---- Who gets it ---------------------------------------------------------------------------------

/**
 * Everyone a newsletter could reach, marked: `$1` the tag ids (empty: any). Stages are chosen by the
 * caller. An address counts once, for the record made first.
 */
const MARKED = `
  with base as (
    select p.id, p.stage, p.created_at, nullif(lower(btrim(p.email)), '') as email
      from spiral.people p
     where p.removed_at is null and p.origin <> 'lead_sheet'
       and (cardinality($1::uuid[]) = 0
            or exists (select 1 from spiral.person_tags pt where pt.person_id = p.id and pt.tag_id = any($1::uuid[])))
  ), marked as (
    select b.*,
           (b.email is null or b.email !~ '^[^@\\s]+@[^@\\s]+$') as no_email,
           exists (select 1 from spiral.suppressions s where s.channel = 'email' and s.address = b.email) as opted_out
      from base b
  )`;

export type AudienceCount = {
  /** People it would go to now. */
  people: number;
  /** In the chosen stages but left out. */
  noEmail: number;
  optedOut: number;
  /** A second record with an address already counted. */
  shared: number;
  /** Per stage, people it could reach (with the tags chosen), for the stage choices. */
  byStage: Partial<Record<Stage, number>>;
};

export async function countAudience(db: Tx, audience: Audience): Promise<AudienceCount> {
  const [stageRows, [chosen]] = await Promise.all([
    db.query<{ stage: Stage; n: number }>(
      `${MARKED} select stage, count(distinct email)::int as n from marked where not no_email and not opted_out group by stage`,
      [audience.tags],
    ),
    db.query<{ people: number; reachable: number; no_email: number; opted_out: number }>(
      `${MARKED} select count(distinct email) filter (where not no_email and not opted_out)::int as people,
                        count(*) filter (where not no_email and not opted_out)::int as reachable,
                        count(*) filter (where no_email)::int as no_email,
                        count(*) filter (where not no_email and opted_out)::int as opted_out
                   from marked where stage = any($2::text[])`,
      [audience.tags, audience.stages],
    ),
  ]);
  return {
    people: chosen.people,
    noEmail: chosen.no_email,
    optedOut: chosen.opted_out,
    shared: chosen.reachable - chosen.people,
    byStage: Object.fromEntries(stageRows.map((r) => [r.stage, r.n])),
  };
}

/** Takes the list it goes to, once, when it starts. Returns how many. */
export async function snapshotRecipients(tx: Tx, newsletterId: string, audience: Audience): Promise<number> {
  const rows = await tx.query(
    `${MARKED}
     insert into spiral.newsletter_recipients (newsletter_id, person_id, email)
     select distinct on (email) $3::uuid, id, email from marked
      where stage = any($2::text[]) and not no_email and not opted_out
      order by email, created_at, id
     on conflict do nothing
     returning person_id`,
    [audience.tags, audience.stages, newsletterId],
  );
  return rows.length;
}

// ---- Reading ------------------------------------------------------------------------------------

export type Stats = {
  /** Everyone it was for (0 until it starts). */
  total: number;
  sent: number;
  /** Not yet handed over, or handed over and not yet gone. */
  going: number;
  failed: number;
  /** Left out on the way (opted out, removed, stopped, too late) or held back by the gate. */
  notSent: number;
  replied: number;
  unsubscribed: number;
};

export type NewsletterRow = {
  id: string;
  name: string;
  subject: string;
  body: string;
  audience: Audience;
  status: NewsletterStatus;
  sendAt: string | null;
  note: string | null;
  updatedAt: string;
  updatedBy: string | null;
  createdBy: string | null;
  scheduledBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  stats: Stats;
};

type Raw = {
  id: string;
  name: string;
  subject: string;
  body: string;
  audience: unknown;
  status: NewsletterStatus;
  send_at: Date | null;
  note: string | null;
  updated_at: Date;
  updated_by: string | null;
  created_by: string | null;
  scheduled_by: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  total: number;
  sent: number;
  going: number;
  failed: number;
  not_sent: number;
  replied: number;
  unsubscribed: number;
};

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

/** Each newsletter with its counts (`where` narrows; the counts come from its own messages). */
const SELECT = `
  select n.id, n.name, n.subject, n.body, n.audience, n.status, n.send_at, n.note, n.updated_at,
         (select coalesce(pr.full_name, pr.email) from spiral.profiles pr where pr.user_id = n.updated_by) as updated_by,
         (select coalesce(pr.full_name, pr.email) from spiral.profiles pr where pr.user_id = n.created_by) as created_by,
         (select coalesce(pr.full_name, pr.email) from spiral.profiles pr where pr.user_id = n.scheduled_by) as scheduled_by,
         n.started_at, n.finished_at,
         coalesce(st.total, 0) as total, coalesce(st.sent, 0) as sent, coalesce(st.going, 0) as going,
         coalesce(st.failed, 0) as failed, coalesce(st.not_sent, 0) as not_sent,
         coalesce(st.replied, 0) as replied, coalesce(st.unsubscribed, 0) as unsubscribed
    from spiral.newsletters n
    left join lateral (
      select count(*)::int as total,
             count(*) filter (where m.status in ('sent', 'delivered'))::int as sent,
             count(*) filter (where r.status = 'waiting' or m.status in ('queued', 'sending', 'unknown'))::int as going,
             count(*) filter (where m.status = 'failed')::int as failed,
             count(*) filter (where r.status = 'skipped' or m.status in ('held', 'canceled'))::int as not_sent,
             count(*) filter (where m.rfc_message_id is not null and exists (
               select 1 from spiral.messages i
                where i.person_id = r.person_id and i.direction = 'in' and i.channel = 'email' and not i.is_auto_reply
                  and (i.in_reply_to = m.rfc_message_id or position(m.rfc_message_id in coalesce(i.references_header, '')) > 0)))::int as replied,
             count(*) filter (where exists (
               select 1 from spiral.suppressions s where s.message_id = r.message_id and s.channel = 'email'))::int as unsubscribed
        from spiral.newsletter_recipients r
        left join spiral.messages m on m.id = r.message_id
       where r.newsletter_id = n.id
    ) st on true`;

function toRow(r: Raw): NewsletterRow {
  const audience = Audience.safeParse(r.audience);
  return {
    id: r.id,
    name: r.name,
    subject: r.subject,
    body: r.body,
    audience: audience.success ? audience.data : Audience.parse({}),
    status: r.status,
    sendAt: iso(r.send_at),
    note: r.note,
    updatedAt: iso(r.updated_at)!,
    updatedBy: r.updated_by,
    createdBy: r.created_by,
    scheduledBy: r.scheduled_by,
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    stats: { total: r.total, sent: r.sent, going: r.going, failed: r.failed, notSent: r.not_sent, replied: r.replied, unsubscribed: r.unsubscribed },
  };
}

/** Every newsletter: what's going out or due first, then drafts, then the sent, newest first. */
export async function listNewsletters(db: Tx): Promise<NewsletterRow[]> {
  const rows = await db.query<Raw>(
    `${SELECT}
     order by case n.status when 'sending' then 0 when 'scheduled' then 1 when 'draft' then 2 else 3 end,
              case when n.status = 'scheduled' then n.send_at end asc,
              coalesce(n.finished_at, n.updated_at) desc`,
  );
  return rows.map(toRow);
}

export async function newsletterById(db: Tx, id: string): Promise<NewsletterRow | null> {
  const [r] = await db.query<Raw>(`${SELECT} where n.id = $1`, [id]);
  return r ? toRow(r) : null;
}

export type RecipientView = {
  personId: string;
  name: string | null;
  email: string;
  /** sent, going, failed, not_sent */
  state: "sent" | "going" | "failed" | "not_sent";
  note: string | null;
  replied: boolean;
  unsubscribed: boolean;
};

export const RECIPIENTS_SHOWN = 500;

/** Who it went to: who answered first, then who unsubscribed, then what didn't go, then the rest. */
export async function recipients(db: Tx, id: string): Promise<RecipientView[]> {
  const rows = await db.query<{
    person_id: string;
    full_name: string | null;
    email: string;
    r_status: string;
    reason: string | null;
    m_status: string | null;
    error: string | null;
    replied: boolean;
    unsubscribed: boolean;
  }>(
    `select r.person_id, p.full_name, r.email, r.status as r_status, r.reason, m.status as m_status, m.error,
            (m.rfc_message_id is not null and exists (
               select 1 from spiral.messages i
                where i.person_id = r.person_id and i.direction = 'in' and i.channel = 'email' and not i.is_auto_reply
                  and (i.in_reply_to = m.rfc_message_id or position(m.rfc_message_id in coalesce(i.references_header, '')) > 0))) as replied,
            exists (select 1 from spiral.suppressions s where s.message_id = r.message_id and s.channel = 'email') as unsubscribed
       from spiral.newsletter_recipients r
       join spiral.people p on p.id = r.person_id
       left join spiral.messages m on m.id = r.message_id
      where r.newsletter_id = $1
      order by 8 desc, 9 desc,
               (r.status = 'skipped' or m.status in ('failed', 'held', 'canceled')) desc,
               lower(coalesce(p.full_name, r.email))
      limit ${RECIPIENTS_SHOWN}`,
    [id],
  );
  return rows.map((r) => ({
    personId: r.person_id,
    name: r.full_name,
    email: r.email,
    state:
      r.r_status === "skipped" || r.m_status === "held" || r.m_status === "canceled"
        ? "not_sent"
        : r.m_status === "failed"
          ? "failed"
          : r.m_status === "sent" || r.m_status === "delivered"
            ? "sent"
            : "going",
    note: r.r_status === "skipped" ? r.reason : r.m_status && ["failed", "held", "canceled"].includes(r.m_status) ? r.error : null,
    replied: r.replied,
    unsubscribed: r.unsubscribed,
  }));
}

/** The tags that can narrow who gets one: every tag, with how many people on the board have it. */
export async function tagChoices(db: Tx): Promise<{ id: string; name: string; count: number }[]> {
  return db.query<{ id: string; name: string; count: number }>(
    `select t.id, t.name, count(p.id)::int as count
       from spiral.tags t
       left join spiral.person_tags pt on pt.tag_id = t.id
       left join spiral.people p on p.id = pt.person_id and p.removed_at is null and p.origin <> 'lead_sheet'
      group by t.id, t.name
      order by count(p.id) desc, lower(t.name)`,
  );
}

// ---- Changing -----------------------------------------------------------------------------------

const CHANGED_MEANWHILE = "Someone changed this newsletter since you opened it. Reload to see their changes.";
const NOT_A_DRAFT = "It isn't a draft any more, so it can't be changed. Reload to see where it's at.";

export async function createNewsletter(db: Tx, actorId: string, name: string): Promise<Result<{ id: string }>> {
  const clean = name.trim();
  if (!clean) return { ok: false, error: "Give the newsletter a name." };
  const [r] = await db.query<{ id: string }>(
    "insert into spiral.newsletters (name, created_by, updated_by) values ($1, $2, $2) returning id",
    [clean.slice(0, NAME_MAX), actorId],
  );
  return { ok: true, id: r.id };
}

/** Saves a draft's words and audience. `base` is the version the person was editing. */
export async function saveNewsletter(db: Db, actorId: string, id: string, base: string, d: Draft): Promise<Result<{ updatedAt: string }>> {
  if (!d.name.trim()) return { ok: false, error: "Give the newsletter a name." };
  return db.transaction(async (tx) => {
    const [n] = await tx.query<{ status: string; updated_at: Date }>("select status, updated_at from spiral.newsletters where id = $1 for update", [id]);
    if (!n) return { ok: false, error: "That newsletter is gone." };
    if (n.status !== "draft") return { ok: false, error: NOT_A_DRAFT };
    if (new Date(n.updated_at).toISOString() !== base) return { ok: false, error: CHANGED_MEANWHILE };
    const [r] = await tx.query<{ updated_at: Date }>(
      `update spiral.newsletters set name = $2, subject = $3, body = $4, audience = $5::jsonb, updated_by = $6, updated_at = now()
        where id = $1 returning updated_at`,
      [id, d.name.trim(), d.subject, d.body, JSON.stringify(d.audience), actorId],
    );
    return { ok: true, updatedAt: new Date(r.updated_at).toISOString() };
  });
}

/** Everything that has to be right before a draft can be scheduled, in words (first problem first). */
export async function scheduleProblems(db: Tx, d: Draft): Promise<string[]> {
  const out = [...wordsProblems(d), ...audienceProblems(d.audience)];
  const settings = await readSettings(db);
  if (!hasPostalAddress(settings)) out.push(NO_POSTAL_ADDRESS);
  if (!d.audience.stages.length) return out;
  const { people } = await countAudience(db, d.audience);
  if (people === 0) out.push("Nobody matches “Who gets it” yet: choose more stages or fewer tags.");
  const max = maxAudience(settings.emailDailyCap);
  if (people > max)
    out.push(
      `That's ${people.toLocaleString("en-US")} people, more than the ${max.toLocaleString("en-US")} who can get it within 3 days at the mailbox's daily limit. Narrow “Who gets it”.`,
    );
  return out;
}

/**
 * Schedules a saved draft (Marcel or OpsLabs), exactly as it was saved (`base`): now, or at a time to
 * come. It goes out once email is On; a newsletter that can't start within a day of its time is missed.
 */
export async function scheduleNewsletter(db: Db, actorId: string, id: string, base: string, sendAt: Date, now = new Date()): Promise<Result> {
  if (sendAt.getTime() < now.getTime() - 5 * 60_000) return { ok: false, error: "That time has passed. Pick a time from now on." };
  if (sendAt.getTime() > now.getTime() + SCHEDULE_DAYS_AHEAD * 86_400_000) return { ok: false, error: `Pick a time within the next ${SCHEDULE_DAYS_AHEAD} days.` };
  return db.transaction(async (tx) => {
    const [n] = await tx.query<{ status: string; updated_at: Date; name: string; subject: string; body: string; audience: unknown }>(
      "select status, updated_at, name, subject, body, audience from spiral.newsletters where id = $1 for update",
      [id],
    );
    if (!n) return { ok: false, error: "That newsletter is gone." };
    if (n.status !== "draft") return { ok: false, error: NOT_A_DRAFT };
    if (new Date(n.updated_at).toISOString() !== base) return { ok: false, error: CHANGED_MEANWHILE };
    const audience = Audience.safeParse(n.audience);
    if (!audience.success) return { ok: false, error: "“Who gets it” isn't readable. Choose the stages again and save." };
    const problems = await scheduleProblems(tx, { name: n.name, subject: n.subject, body: n.body, audience: audience.data });
    if (problems.length) return { ok: false, error: problems[0] };
    await tx.query(
      `update spiral.newsletters set status = 'scheduled', send_at = $2, scheduled_by = $3, note = null, updated_at = now() where id = $1`,
      [id, new Date(Math.max(sendAt.getTime(), now.getTime())).toISOString(), actorId],
    );
    return { ok: true };
  });
}

/** Back to a draft, if it hasn't started going out. */
export async function unscheduleNewsletter(db: Tx, actorId: string, id: string): Promise<Result> {
  const rows = await db.query(
    "update spiral.newsletters set status = 'draft', send_at = null, scheduled_by = null, updated_by = $2, updated_at = now() where id = $1 and status = 'scheduled' returning id",
    [id, actorId],
  );
  return rows.length ? { ok: true } : { ok: false, error: "It has already started going out. Stop it instead." };
}

/**
 * Stops one that's scheduled or going out: whoever it hasn't reached yet doesn't get it. An email
 * already being handed to Gmail can't be called back, so it may still arrive.
 */
export async function stopNewsletter(db: Db, actorId: string, id: string): Promise<Result<{ sent: number; stopped: number }>> {
  return db.transaction(async (tx) => {
    const [n] = await tx.query<{ status: string }>("select status from spiral.newsletters where id = $1 for update", [id]);
    if (!n) return { ok: false, error: "That newsletter is gone." };
    if (n.status !== "scheduled" && n.status !== "sending") return { ok: false, error: "It isn't going out, so there's nothing to stop." };
    const canceled = await tx.query(
      `update spiral.messages set status = 'canceled', error = 'The newsletter was stopped before this went.', updated_at = now()
        where newsletter_id = $1 and status = 'queued' returning id`,
      [id],
    );
    const skipped = await tx.query(
      "update spiral.newsletter_recipients set status = 'skipped', reason = 'stopped' where newsletter_id = $1 and status = 'waiting' returning person_id",
      [id],
    );
    await tx.query(
      "update spiral.newsletters set status = 'stopped', stopped_by = $2, finished_at = now(), updated_at = now() where id = $1",
      [id, actorId],
    );
    const [{ sent }] = await tx.query<{ sent: number }>(
      "select count(*)::int as sent from spiral.messages where newsletter_id = $1 and status in ('sending', 'sent', 'delivered', 'unknown')",
      [id],
    );
    return { ok: true, sent, stopped: canceled.length + skipped.length };
  });
}

/** A copy to change and send again, as a draft. */
export async function duplicateNewsletter(db: Tx, actorId: string, id: string): Promise<Result<{ id: string }>> {
  const [r] = await db.query<{ id: string }>(
    `insert into spiral.newsletters (name, subject, body, audience, created_by, updated_by)
     select left('Copy of ' || name, ${NAME_MAX}), subject, body, audience, $2, $2 from spiral.newsletters where id = $1
     returning id`,
    [id, actorId],
  );
  return r ? { ok: true, id: r.id } : { ok: false, error: "That newsletter is gone." };
}

/** Deletes one that never went to anyone (a draft, or one stopped or missed before it started). */
export async function deleteNewsletter(db: Tx, id: string): Promise<Result> {
  const rows = await db.query(
    `delete from spiral.newsletters n
      where n.id = $1 and n.status in ('draft', 'stopped', 'missed') and n.started_at is null
        and not exists (select 1 from spiral.messages m where m.newsletter_id = n.id)
      returning id`,
    [id],
  );
  return rows.length ? { ok: true } : { ok: false, error: "Only a newsletter that never went to anyone can be deleted." };
}
