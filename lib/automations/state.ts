/**
 * A lead as an automation sees it, the conditions an "if" step or a trigger checks against it, and
 * the reasons a run stops early, both as they happen (an event) and when a step is about to send
 * (the lead's state now), so nothing goes out to someone who replied a second ago.
 */
import type { Db } from "@/lib/db/types";
import { toE164 } from "@/lib/phone";
import { tagKey } from "@/lib/tag-key";
import type { Condition, Exit, Goal } from "./definition";
import type { EventRow } from "./events";

type Tx = Pick<Db, "query">;

export type LeadState = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  stage: string;
  kind: "lead" | "agent";
  plan: string | null;
  license_number: string | null;
  origin: string;
  removed_at: Date | string | null;
  assigned_to: string | null;
  last_contacted_at: Date | string | null;
  tags: Set<string>;
};

export async function leadState(tx: Tx, personId: string): Promise<LeadState | null> {
  const [p] = await tx.query<Omit<LeadState, "tags"> & { tags: string[] | null }>(
    `select p.id, p.full_name, p.email, p.phone, p.stage, p.kind, p.plan, p.license_number, p.origin, p.removed_at, p.assigned_to, p.last_contacted_at,
            array(select lower(t.name) from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = p.id) as tags
       from spiral.people p where p.id = $1`,
    [personId],
  );
  return p ? { ...p, tags: new Set(p.tags ?? []) } : null;
}

/** What the run knew when it started (for "they move out of the stage they were in"). */
export type RunContext = Record<string, unknown> & { stageAtStart?: string; kindAtStart?: string };

/**
 * The lead as the run sees them: a sign-up's own plan (the one just paid for, in the event) over the
 * plan on file, which may be one the team noted earlier by hand and that a sign-up never overwrites.
 */
export const withEventPlan = (s: LeadState, context: RunContext): LeadState =>
  typeof context.plan === "string" && context.plan.trim() ? { ...s, plan: context.plan } : s;

export function evaluate(c: Condition, s: LeadState, context: RunContext): boolean {
  if ("hasTag" in c) return s.tags.has(c.hasTag.trim().toLowerCase());
  if ("stageIs" in c) return (c.stageIs as string[]).includes(s.stage);
  if ("planIs" in c) return Boolean(s.plan && (c.planIs as string[]).includes(s.plan));
  if ("kindIs" in c) return s.kind === c.kindIs;
  if ("hasEmail" in c) return Boolean(s.email);
  if ("hasPhone" in c) return Boolean(s.phone && toE164(s.phone));
  if ("hasLicense" in c) return Boolean(s.license_number?.trim());
  if ("contextIs" in c) {
    const v = context[c.contextIs.key];
    const want = Array.isArray(c.contextIs.equals) ? c.contextIs.equals : [c.contextIs.equals];
    // The tag that started it matches however it's spelled, as a tag trigger does.
    const norm = c.contextIs.key === "tag" ? tagKey : (x: string) => x.toLowerCase();
    return v !== undefined && v !== null && want.some((w) => norm(w) === norm(String(v)));
  }
  if ("all" in c) return c.all.every((x) => evaluate(x, s, context));
  if ("any" in c) return c.any.some((x) => evaluate(x, s, context));
  return !evaluate(c.not, s, context);
}

type RunForExit = { id: string; started_at: Date | string; context: RunContext };

/** Whether the lead has the tag that means the run has done its job (however the tag is spelled). */
export function goalReached(goal: Goal | undefined, s: LeadState): boolean {
  if (!goal) return false;
  const want = tagKey(goal.tag);
  for (const t of s.tags) if (tagKey(t) === want) return true;
  return false;
}

/** Whether this event is the lead getting that tag, after the run started (and not from the run itself). */
export function goalEvent(e: EventRow, run: RunForExit, goal: Goal | undefined): boolean {
  if (!goal || e.type !== "tag.added") return false;
  if (e.cause_run_id === run.id || new Date(e.at) < new Date(run.started_at)) return false;
  return typeof e.data?.tag === "string" && tagKey(e.data.tag) === tagKey(goal.tag);
}

/** The reason an event stops this run, if it does (and the run asked to stop for it). */
export function eventExit(e: EventRow, run: RunForExit, exits: Exit[]): Exit | null {
  if (e.cause_run_id === run.id || new Date(e.at) < new Date(run.started_at)) return null;
  const want = new Set(exits);
  const d = e.data ?? {};
  // Not something that just happened: a meeting booked long ago, started late for one automation
  // ("Start it for them"), or the calendar's first read filling in what's already there.
  if (d.forAutomation || d.fillIn) return null;
  const pick = (x: Exit) => (want.has(x) ? x : null);
  switch (e.type) {
    case "message.received":
      return pick("replied");
    case "appointment.booked":
      return pick("booked");
    case "contact.made":
      return pick("contacted");
    case "lead.removed":
      return pick("removed");
    case "opted_out":
      // "Do not call" leaves their emails and texts alone.
      return d.channel === "call" ? null : pick("opted_out");
    case "form.submitted":
      return d.entryType === "complete" && d.formKind === "signup" ? pick("signed") : null;
    case "stage.changed":
      if (d.to === "signed" && want.has("signed")) return "signed";
      if (want.has("stage_left") && run.context.stageAtStart && d.to !== run.context.stageAtStart) return "stage_left";
      return null;
    default:
      return null;
  }
}

/**
 * The reason to stop now, judged from the lead's state, checked right before a step sends: a reply,
 * a booking or a sign-up since the run started, a hand contact, removal, an opt-out, becoming an agent.
 */
export async function stateExit(tx: Tx, run: RunForExit, exits: Exit[], s: LeadState): Promise<Exit | null> {
  const since = new Date(run.started_at).toISOString();
  // "Since the run started" is read from the run itself, in SQL: a JS date has only milliseconds,
  // and the message, meeting or opt-out that started the run (written by now() in the same
  // transaction as its event) would otherwise look like it came after it.
  const runId = run.id || null;
  const after = "coalesce((select started_at from spiral.automation_runs where id = $3::uuid), $2::timestamptz)";
  for (const x of exits) {
    switch (x) {
      case "removed":
        if (s.removed_at) return x;
        break;
      case "signed":
        if (s.stage === "signed" && run.context.stageAtStart !== "signed") return x;
        break;
      case "stage_left":
        if (run.context.stageAtStart && s.stage !== run.context.stageAtStart) return x;
        break;
      case "agent":
        if (s.kind === "agent" && run.context.kindAtStart !== "agent") return x;
        break;
      case "contacted":
        if (s.last_contacted_at && new Date(s.last_contacted_at) > new Date(since)) return x;
        break;
      case "replied": {
        const [r] = await tx.query(
          `select 1 from spiral.messages where person_id = $1 and direction = 'in' and not is_auto_reply and created_at > ${after} limit 1`,
          [s.id, since, runId],
        );
        if (r) return x;
        break;
      }
      case "booked": {
        const [r] = await tx.query(`select 1 from spiral.appointments where person_id = $1 and created_at > ${after} and status in ('booked', 'confirmed') limit 1`, [
          s.id,
          since,
          runId,
        ]);
        if (r) return x;
        break;
      }
      case "opted_out": {
        const addresses = [s.email?.toLowerCase(), toE164(s.phone)].filter(Boolean);
        if (!addresses.length) break;
        const [r] = await tx.query(
          `select 1 from spiral.suppressions where address = any($1::text[]) and channel in ('email', 'sms') and created_at > ${after} limit 1`,
          [addresses, since, runId],
        );
        if (r) return x;
        break;
      }
    }
  }
  return null;
}
