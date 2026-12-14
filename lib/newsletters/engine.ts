/**
 * Sending newsletters, a few at a time (the scheduler asks /api/cron/newsletters every minute).
 *
 * Each tick: a scheduled newsletter more than a day past its time that never started is missed; then,
 * only while email is On, not paused and the mailbox is connected, each due newsletter in turn (its
 * row locked, so two servers never work on one) takes its list when it starts and hands the next few
 * people's emails to the outbox, which sends them through the same gate as everything else (opt-outs,
 * removed leads, the daily limit, the mode). At most `PER_MINUTE` a minute across all newsletters,
 * and never into the room kept for replies and automations (`RESERVE`). Each person's email is
 * queued in the same transaction that marks them done, so nobody gets one twice.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/db/types";
import { queueMessage } from "@/lib/messaging/outbox";
import { effectiveModes, hasPostalAddress, readSettings, type Ceiling } from "@/lib/messaging/settings";
import { unsubscribeToken, unsubscribeUrls } from "@/lib/messaging/unsubscribe";
import type { Plan } from "@/lib/leads/types";
import { composeNewsletter, logoUrlFor } from "./compose";
import { Audience, FINISH_WITHIN_HOURS, PER_MINUTE, RESERVE, START_WITHIN_HOURS } from "./rules";
import { snapshotRecipients } from "./store";

export type NewsletterDeps = {
  db: Db;
  ceiling: Ceiling;
  appUrl: string | null;
  encryptionKey: Buffer | null;
  mailFrom: string;
  mailboxConnected: boolean;
  now?: () => Date;
};

export type NewsletterTick = {
  /** Why nothing could go this tick, in words (null when sending could go ahead). */
  waiting: string | null;
  started: number;
  queued: number;
  skipped: number;
  finished: number;
  missed: number;
};

/** Why newsletters can't go out right now, in words, or null when they can. */
export async function whyWaiting(deps: Omit<NewsletterDeps, "now">): Promise<string | null> {
  const settings = await readSettings(deps.db);
  const mode = effectiveModes(deps.ceiling, settings).email;
  if (settings.paused) return "All sending is paused.";
  if (mode !== "live") return mode === "allowlist" ? "Email is in Test, so only the team's own addresses get anything." : "Email is switched off.";
  if (!deps.mailboxConnected) return "info@'s mailbox isn't connected.";
  if (!deps.appUrl || !deps.encryptionKey) return "Spiral OS can't make unsubscribe links (APP_URL or the encryption key isn't set).";
  if (!hasPostalAddress(settings)) return "Spiral NY's postal address is missing.";
  return null;
}

/** Emails a newsletter may hand over now: this minute's share, within the mailbox's room for today. */
async function room(db: Pick<Db, "query">, dailyCap: number, now: Date): Promise<number> {
  // Three counts, each on its own index: sent in the last day, waiting to go, newsletters this minute.
  const [r] = await db.query<{ day: number; minute: number }>(
    `select (select count(*) from spiral.messages
              where channel = 'email' and direction = 'out' and claimed_at > $1::timestamptz - interval '24 hours'
                and status in ('sending', 'sent', 'delivered', 'unknown'))::int
          + (select count(*) from spiral.messages where status = 'queued' and channel = 'email')::int as day,
            (select count(*) from spiral.newsletter_recipients
              where status = 'queued' and queued_at > $1::timestamptz - interval '1 minute')::int as minute`,
    [now.toISOString()],
  );
  return Math.max(0, Math.min(PER_MINUTE - r.minute, dailyCap - RESERVE - r.day));
}

export async function processNewsletters(deps: NewsletterDeps): Promise<NewsletterTick> {
  const now = deps.now?.() ?? new Date();
  const out: NewsletterTick = { waiting: null, started: 0, queued: 0, skipped: 0, finished: 0, missed: 0 };
  const { db } = deps;
  out.waiting = await whyWaiting(deps);

  // Missed: too long past its time to start (sending was off or paused, or Spiral OS was down).
  const missed = await db.query(
    `update spiral.newsletters
        set status = 'missed', finished_at = $1::timestamptz, updated_at = $1::timestamptz,
            note = $2
      where status = 'scheduled' and send_at < $1::timestamptz - make_interval(hours => $3)
      returning id`,
    [
      now.toISOString(),
      `It couldn't start within a day of its time, so nobody got it${out.waiting ? `: ${out.waiting.replace(/^./, (c) => c.toLowerCase())}` : "."} Duplicate it to send it again.`,
      START_WITHIN_HOURS,
    ],
  );
  out.missed = missed.length;
  if (out.waiting) return out;

  const settings = await readSettings(db);
  const due = await db.query<{ id: string }>(
    "select id from spiral.newsletters where status in ('scheduled', 'sending') and send_at <= $1 order by send_at, id",
    [now.toISOString()],
  );
  for (const { id } of due) {
    const r = await stepNewsletter(deps, id, settings.emailDailyCap, settings.companyAddress, now);
    out.started += r.started ? 1 : 0;
    out.queued += r.queued;
    out.skipped += r.skipped;
    out.finished += r.finished ? 1 : 0;
  }
  return out;
}

type Step = { started: boolean; queued: number; skipped: number; finished: boolean };

async function stepNewsletter(deps: NewsletterDeps, id: string, dailyCap: number, companyAddress: string, now: Date): Promise<Step> {
  const res: Step = { started: false, queued: 0, skipped: 0, finished: false };
  return deps.db.transaction(async (tx) => {
    // One newsletter step at a time across every server, so this minute's share and the day's room
    // are counted once, never by two servers at the same moment.
    await tx.query("select pg_advisory_xact_lock(hashtext('spiral.newsletters.send'))");
    const budget = await room(tx, dailyCap, now);
    const [n] = await tx.query<{ status: string; subject: string; body: string; audience: unknown; started_at: Date | null }>(
      "select status, subject, body, audience, started_at from spiral.newsletters where id = $1 and status in ('scheduled', 'sending') for update skip locked",
      [id],
    );
    if (!n) return res;
    let startedAt = n.started_at ? new Date(n.started_at) : null;
    if (n.status === "scheduled") {
      const audience = Audience.parse(n.audience);
      const count = await snapshotRecipients(tx, id, audience);
      startedAt = now;
      res.started = true;
      await tx.query("update spiral.newsletters set status = 'sending', started_at = $2, updated_at = $2 where id = $1", [id, now.toISOString()]);
      if (count === 0) {
        await tx.query(
          "update spiral.newsletters set status = 'sent', finished_at = $2, note = 'Nobody matched “Who gets it” when it started.' where id = $1",
          [id, now.toISOString()],
        );
        res.finished = true;
        return res;
      }
    }
    const deadline = new Date(startedAt!.getTime() + FINISH_WITHIN_HOURS * 3_600_000);
    if (now > deadline) {
      const late = await tx.query(
        "update spiral.newsletter_recipients set status = 'skipped', reason = 'too_late' where newsletter_id = $1 and status = 'waiting' returning person_id",
        [id],
      );
      res.skipped += late.length;
      if (late.length)
        await tx.query("update spiral.newsletters set note = $2 where id = $1", [
          id,
          `It was still going out ${FINISH_WITHIN_HOURS / 24} days after it started, so the last ${late.length.toLocaleString("en-US")} weren't sent.`,
        ]);
    } else if (budget > 0) {
      const people = await tx.query<{
        person_id: string;
        email: string;
        full_name: string | null;
        current_email: string | null;
        phone: string | null;
        plan: Plan | null;
        removed: boolean;
        opted_out: boolean;
      }>(
        `select r.person_id, r.email, p.full_name, lower(btrim(p.email)) as current_email, p.phone, p.plan,
                (p.removed_at is not null) as removed,
                exists (select 1 from spiral.suppressions s where s.channel = 'email' and s.address = r.email) as opted_out
           from spiral.newsletter_recipients r join spiral.people p on p.id = r.person_id
          where r.newsletter_id = $1 and r.status = 'waiting'
          order by r.email
          limit $2
          for update of r skip locked`,
        [id, budget],
      );
      for (const p of people) {
        const skip = p.opted_out ? "opted_out" : p.removed ? "removed" : p.current_email !== p.email ? "email_changed" : null;
        const messageId = randomUUID();
        const composed = skip
          ? null
          : composeNewsletter(
              { subject: n.subject, body: n.body },
              { full_name: p.full_name, email: p.email, phone: p.phone, plan: p.plan },
              {
                unsubscribeUrl: unsubscribeUrls(deps.appUrl!, unsubscribeToken(messageId, deps.encryptionKey!)).page,
                companyAddress,
                logoUrl: logoUrlFor(deps.appUrl),
              },
            );
        if (skip || !composed?.ok) {
          await tx.query("update spiral.newsletter_recipients set status = 'skipped', reason = $3 where newsletter_id = $1 and person_id = $2", [
            id,
            p.person_id,
            skip ?? (composed && !composed.ok ? composed.error : "Not sent"),
          ]);
          res.skipped++;
          continue;
        }
        await queueMessage(tx, {
          id: messageId,
          personId: p.person_id,
          channel: "email",
          purpose: "marketing",
          to: p.email,
          toName: p.full_name,
          fromAddress: deps.mailFrom,
          fromName: "Spiral NY",
          subject: composed.email.subject,
          bodyText: composed.email.text,
          bodyHtml: composed.email.html,
          senderId: null,
          quietHours: "ignore",
          sendAfter: now,
          maxLateAt: deadline,
          newsletterId: id,
        });
        await tx.query(
          "update spiral.newsletter_recipients set status = 'queued', message_id = $3, queued_at = $4 where newsletter_id = $1 and person_id = $2",
          [id, p.person_id, messageId, now.toISOString()],
        );
        res.queued++;
      }
    }
    const [{ left }] = await tx.query<{ left: number }>(
      "select count(*)::int as left from spiral.newsletter_recipients where newsletter_id = $1 and status = 'waiting'",
      [id],
    );
    if (left === 0) {
      await tx.query("update spiral.newsletters set status = 'sent', finished_at = $2, updated_at = $2 where id = $1 and status = 'sending'", [id, now.toISOString()]);
      res.finished = true;
    }
    return res;
  });
}
