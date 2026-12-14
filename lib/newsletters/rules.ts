/**
 * Newsletters' rules that the browser and the server share: who a newsletter can go to, how fast it
 * goes out, and what has to be right before it can be scheduled, each in plain words.
 *
 * Pace: Gmail lets one Workspace mailbox send 2,000 messages a day (Google's "Gmail sending limits
 * in Google Workspace"), and Settings → Sending caps Spiral OS lower still (`emailDailyCap`). A
 * newsletter uses that cap minus `RESERVE`, so replies, automations and alerts always fit, and at
 * most `PER_MINUTE` a minute, so a big send never arrives at Gmail as one burst.
 */
import { z } from "zod";
import { MERGE_FIELDS } from "@/lib/messaging/render";
import { STAGE_KEYS, STAGES, type Stage } from "@/lib/leads/types";

export const PER_MINUTE = 10;
/** Emails a day always kept for the team's replies, automations and alerts. */
export const RESERVE = 300;
/** A newsletter still going out this long after it started is cut short: news goes stale. */
export const FINISH_WITHIN_HOURS = 72;
/** A scheduled newsletter that couldn't start (email off or paused) this long after its time is missed. */
export const START_WITHIN_HOURS = 24;
/** As far ahead as one can be scheduled. */
export const SCHEDULE_DAYS_AHEAD = 60;

export const NAME_MAX = 80;
export const SUBJECT_MAX = 200;
export const BODY_MAX = 20_000;

export const NEWSLETTER_STATUSES = ["draft", "scheduled", "sending", "sent", "stopped", "missed"] as const;
export type NewsletterStatus = (typeof NEWSLETTER_STATUSES)[number];

/** Not interested is left out unless someone chooses it: most of them asked for nothing more. */
export const DEFAULT_STAGES: Stage[] = STAGES.filter((s) => s.key !== "not_interested").map((s) => s.key);

export const Audience = z.object({
  stages: z.array(z.enum(STAGE_KEYS)).max(STAGES.length).default(DEFAULT_STAGES),
  /** Tag ids: people with any of them. None = everyone in those stages. */
  tags: z.array(z.string().uuid()).max(20).default([]),
});
export type Audience = z.infer<typeof Audience>;

export const Draft = z.object({
  name: z.string().max(NAME_MAX, `Keep the name under ${NAME_MAX} characters.`),
  subject: z.string().max(SUBJECT_MAX, `Keep the subject under ${SUBJECT_MAX} characters.`),
  body: z.string().max(BODY_MAX, "That email is too long for a newsletter."),
  audience: Audience,
});
export type Draft = z.infer<typeof Draft>;

/** The fields a newsletter can use: the lead's own (it comes from Spiral NY, so never "your name"). */
export const NEWSLETTER_FIELDS = MERGE_FIELDS.filter((f) => !f.key.startsWith("my_"));
/**
 * Fields some leads don't have: each needs a fallback, words ("there") or nothing at all ({{phone|}}
 * leaves it out), so nobody is skipped or gets "Hi ,".
 */
const NEEDS_FALLBACK = new Set(["first_name", "last_name", "full_name", "phone", "plan"]);
const ALIASES: Record<string, string> = {
  "contact.first_name": "first_name",
  "contact.firstname": "first_name",
  "contact.last_name": "last_name",
  "contact.lastname": "last_name",
  "contact.name": "full_name",
  "contact.full_name": "full_name",
  "contact.email": "email",
  "contact.phone": "phone",
  name: "full_name",
};
const FIELD = /\{\{\s*([a-zA-Z_.]+)\s*(?:\|([^}]*))?\}\}/g;

const fieldLabel = (key: string) => MERGE_FIELDS.find((f) => f.key === key)?.label ?? key;

/** What's wrong with the words, first problem first ([] when it can go). */
export function wordsProblems(d: Pick<Draft, "name" | "subject" | "body">): string[] {
  const out: string[] = [];
  if (!d.name.trim()) out.push("Give the newsletter a name.");
  if (!d.subject.trim()) out.push("Write a subject.");
  if (!d.body.trim()) out.push("Write the email.");
  const seen = new Set<string>();
  for (const text of [d.subject, d.body]) {
    for (const m of text.matchAll(FIELD)) {
      const raw = m[1].toLowerCase();
      const key = NEWSLETTER_FIELDS.some((f) => f.key === raw) ? raw : ALIASES[raw];
      const problem = !key
        ? raw.startsWith("my_") || raw.startsWith("user.")
          ? "A newsletter comes from Spiral NY, so it can't use your name. Take that field out."
          : `Spiral OS doesn't know {{${m[1]}}}. Take it out or pick a field from “Insert a field”.`
        : NEEDS_FALLBACK.has(key) && m[2] === undefined
          ? `Give “${fieldLabel(key)}” a fallback (click it), for people who don't have one.`
          : null;
      if (problem && !seen.has(problem)) {
        seen.add(problem);
        out.push(problem);
      }
    }
  }
  return out;
}

export function audienceProblems(a: Audience): string[] {
  return a.stages.length ? [] : ["Choose at least one stage under “Who gets it”."];
}

/** "about 40 minutes", "about 3 hours", "about 2 days": how long a newsletter takes to go out. */
export function paceLabel(people: number, perDay: number): string {
  if (people <= 0) return "no time";
  if (perDay <= 0) return "until the mailbox has room again";
  // Each day's room goes out at PER_MINUTE; the next day's starts once the first day's sends are
  // 24 hours old.
  const fullDays = Math.floor((people - 1) / perDay);
  const minutes = Math.ceil((people - fullDays * perDay) / PER_MINUTE) + fullDays * 24 * 60;
  if (minutes <= 1) return "about a minute";
  if (minutes < 60) return `about ${Math.ceil(minutes / 5) * 5} minutes`;
  if (minutes < 24 * 60) {
    const h = Math.round(minutes / 60);
    return h <= 1 ? "about an hour" : `about ${h} hours`;
  }
  const d = Math.round(minutes / (24 * 60));
  return d <= 1 ? "about a day" : `about ${d} days`;
}

/** Room a newsletter has in a day: the mailbox's limit less what's kept for everything else. */
export const perDay = (dailyCap: number) => Math.max(0, dailyCap - RESERVE);

/** At most this many people: what goes out before a newsletter is cut short. */
export const maxAudience = (dailyCap: number) => Math.floor((FINISH_WITHIN_HOURS / 24) * perDay(dailyCap));

export const STATUS_LABELS: Record<NewsletterStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  sending: "Sending",
  sent: "Sent",
  stopped: "Stopped",
  missed: "Not sent",
};

/** What a skipped person's reason means, in words. */
export const SKIP_REASONS: Record<string, string> = {
  opted_out: "Opted out of email before it reached them",
  removed: "Removed from Leads before it reached them",
  email_changed: "Their email changed before it reached them",
  too_late: "It was still going out after 3 days, so the rest weren't sent",
  stopped: "Stopped before it reached them",
};
export const skipReason = (code: string | null) => (code ? (SKIP_REASONS[code] ?? code) : "Not sent");
