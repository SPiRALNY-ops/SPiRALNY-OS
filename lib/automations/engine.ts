/**
 * The automation runner. Two halves, both safe to run from several servers at once:
 *
 *  processEvents  reads the event outbox in order (one server at a time, a lease): stops runs the
 *                 event ends (a reply, a booking, a sign-up...), moves or ends waits on an
 *                 appointment that changed or was canceled, and starts runs of automations the
 *                 event triggers (only events that may start runs, from after the automation was
 *                 switched on, never from its own steps, at most MAX_DEPTH deep).
 *  runDue         claims runs that are due (FOR UPDATE SKIP LOCKED plus a short lock), and walks
 *                 each one's program a step at a time, one transaction per step: a run never does
 *                 a step twice and never skips one, whatever stops in between.
 *
 * Before every action a run checks whether it should stop (stateExit), so nothing goes out to
 * someone who replied, booked or signed up a moment ago. A send that is due but late beyond its
 * step's limit is skipped as "missed" (a reminder after the meeting is worse than none). Test runs
 * (an automation in Test mode, running beside HighLevel) record what they would do and change
 * nothing. Sends go through the outbox (lib/messaging/outbox.ts), so the send gate, quiet hours,
 * opt-outs and the sending switches all still apply.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/db/types";
import { alertTeam } from "@/lib/messaging/inbound";
import { queueMessage } from "@/lib/messaging/outbox";
import { emailAttachments, filesNeeded } from "./files";
import { hasPostalAddress, NO_POSTAL_ADDRESS, readSettings } from "@/lib/messaging/settings";
import { unsubscribeToken, unsubscribeUrls } from "@/lib/messaging/unsubscribe";
import { stageLabel } from "@/lib/leads/types";
import { cantText, toE164 } from "@/lib/phone";
import { acquireLease, readMarker, releaseLease, renewLease } from "@/lib/sync/lease";
import { welcomeToken } from "@/lib/forms/security";
import { addDaysTo, addWallDays, clockLabel, wallTime, zonedInstant } from "@/lib/time";
import { automationValues, composeEmail, composeText } from "./compose";
import { compile, DefinitionSchema, goalWords, sendsEmail, startsOf, type Definition, type Exit, type Goal, type Instruction, type Step } from "./definition";
import { emit, matches, MAX_DEPTH, type EventRow } from "./events";
import { definitionProblems } from "./validate";
import { evaluate, eventExit, goalEvent, goalReached, leadState, stateExit, withEventPlan, type LeadState, type RunContext } from "./state";

type Tx = Pick<Db, "query">;

export type EngineDeps = {
  db: Db;
  timeZone: string;
  /** For unsubscribe links and the logo in emails (null: no link, the name instead of the logo). */
  appUrl: string | null;
  encryptionKey: Buffer | null;
  /** The mailbox automated email goes out from (info@). */
  mailFrom: string;
  /** Whether Gmail is read for replies: a step that stops on a reply then waits for a fresh read. */
  mailboxConnected: boolean;
  now?: () => Date;
};

/** A step that stops on a reply only sends when info@ was read for replies this recently. */
const REPLY_CHECK_FRESH_MS = 90_000;
const REPLY_CHECK_DEFER_MS = 60_000;
/** A run that fails a step this many times in a row stops with the error. */
const MAX_ATTEMPTS = 3;
const RETRY_MS = 5 * 60_000;
/** How long a claimed run is held before another server may take it over. */
const LOCK_MS = 2 * 60_000;

const EXIT_WORDS: Record<Exit | "appointment_canceled", string> = {
  replied: "they replied",
  booked: "they booked a meeting",
  signed: "they signed up",
  stage_left: "they moved to another stage",
  contacted: "the team reached them",
  removed: "they were removed from Leads",
  opted_out: "they opted out",
  agent: "they became an agent",
  appointment_canceled: "the appointment was canceled",
};

// ---------------------------------------------------------------------------------------------
// Automations and versions

export type AutomationSpec = { key: string; name: string; description: string; folder?: string; definition: unknown };

/** Whether a definition can run, and if not why, in words (lib/automations/validate.ts). */
export function checkDefinition(input: unknown): { ok: true; definition: Definition } | { ok: false; error: string } {
  const problems = definitionProblems(input);
  if (problems.length) return { ok: false, error: problems.join(" ") };
  return { ok: true, definition: DefinitionSchema.parse(input) };
}

/** A stable text of a value (keys sorted), to tell whether a definition changed. */
const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v as object)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
          .join(",")}}`
      : JSON.stringify(v);

/**
 * Makes sure each automation in the library exists (a new one starts Off) and that its latest
 * version is the library's definition, publishing a new version when it changed. Runs already
 * going keep the version they started on. One a person has changed in the builder
 * (customized_at) is theirs from then on: the library never updates it again.
 */
export async function syncLibrary(db: Db, library: AutomationSpec[]): Promise<{ created: number; published: number }> {
  let created = 0;
  let published = 0;
  for (const spec of library) {
    const checked = checkDefinition(spec.definition);
    if (!checked.ok) throw new Error(`Automation “${spec.key}”: ${checked.error}`);
    await db.transaction(async (tx) => {
      const [a] = await tx.query<{ id: string; inserted: boolean }>(
        `insert into spiral.automations (key, name, description, folder) values ($1, $2, $3, $4)
         on conflict (key) do update set name = excluded.name, description = excluded.description, folder = coalesce(spiral.automations.folder, excluded.folder), updated_at = now()
           where spiral.automations.customized_at is null
             and (spiral.automations.name, spiral.automations.description, spiral.automations.folder) is distinct from (excluded.name, excluded.description, coalesce(spiral.automations.folder, excluded.folder))
         returning id, (xmax = 0) as inserted`,
        [spec.key, spec.name, spec.description, spec.folder ?? null],
      );
      const [row] = a ? [a] : await tx.query<{ id: string; customized_at: Date | null }>("select id, customized_at from spiral.automations where key = $1", [spec.key]);
      const automationId = row.id;
      if (a?.inserted) created++;
      // Its goal's tag ("Documents received") is there to pick from the start, so nobody has to
      // type it (a misspelling would never end it).
      if (checked.definition.goal) await tx.query("insert into spiral.tags (name) values ($1) on conflict (lower(name)) do nothing", [checked.definition.goal.tag]);
      if (!a && (row as { customized_at: Date | null }).customized_at) return; // a person's version now
      const [latest] = await tx.query<{ number: number; definition: unknown }>(
        "select number, definition from spiral.automation_versions where automation_id = $1 order by number desc limit 1 for update",
        [automationId],
      );
      if (latest && stable(latest.definition) === stable(checked.definition)) return;
      await tx.query("insert into spiral.automation_versions (automation_id, number, definition, program) values ($1, $2, $3::jsonb, $4::jsonb)", [
        automationId,
        (latest?.number ?? 0) + 1,
        JSON.stringify(checked.definition),
        JSON.stringify(compile(checked.definition.steps)),
      ]);
      published++;
    });
  }
  return { created, published };
}

export type Mode = "off" | "test" | "on";

/**
 * Switches an automation Off, to Test or On. Runs of the other kind end (switching from Test to On
 * ends the test runs; On starts from events that happen from now on).
 */
export async function setMode(db: Db, key: string, mode: Mode, actorId: string | null): Promise<{ ok: true; canceled: number } | { ok: false; error: string }> {
  return db.transaction(async (tx) => {
    const [a] = await tx.query<{ id: string; mode: Mode; archived: boolean }>("select id, mode, archived_at is not null as archived from spiral.automations where key = $1 for update", [key]);
    if (!a) return { ok: false, error: "That automation doesn't exist." };
    if (a.mode === mode) return { ok: true, canceled: 0 };
    // An archived automation is listed nowhere, so nobody could switch it off again: it stays Off.
    if (a.archived && mode !== "off") return { ok: false, error: "That automation was archived, so it can't be switched on." };
    // An email that promises its files never goes without them.
    if (mode !== "off") {
      const needed = await filesNeeded(tx, key);
      if (needed.length) return { ok: false, error: needed.join(" ") };
    }
    await tx.query("update spiral.automations set mode = $2, mode_changed_at = now(), mode_changed_by = $3, updated_at = now() where id = $1", [a.id, mode, actorId]);
    const keepTest = mode === "test";
    const ended = await tx.query<{ id: string }>(
      `update spiral.automation_runs set status = 'canceled', finished_at = now(), exit_reason = $3, locked_until = null
        where automation_id = $1 and status = 'active' and ($2 = 'off' or test <> $4)
        returning id`,
      [a.id, mode, mode === "off" ? "The automation was switched off." : mode === "on" ? "The automation was switched on; test runs ended." : "The automation went back to Test.", keepTest],
    );
    for (const r of ended) await log(tx, r.id, null, "canceled", mode === "off" ? "Stopped: the automation was switched off." : "Stopped: the automation changed mode.");
    return { ok: true, canceled: ended.length };
  });
}

/** Each automation's newest version, which is what its runs follow. */
const NEWEST = `join lateral (select definition from spiral.automation_versions where automation_id = a.id order by number desc limit 1) v on true`;

/** How many automations are On and send email: while any is, Spiral NY's postal address must stay set. */
export async function emailingAutomationsOn(db: Tx): Promise<number> {
  const rows = await db.query<{ definition: Definition }>(`select v.definition from spiral.automations a ${NEWEST} where a.mode = 'on' and a.archived_at is null`);
  return rows.filter((r) => sendsEmail(r.definition.steps)).length;
}

/** Why this automation can't go On yet, if it can't: it sends email and there's no postal address to put on it. */
export async function postalAddressNeeded(db: Tx, key: string): Promise<string | null> {
  const [a] = await db.query<{ definition: Definition }>(`select v.definition from spiral.automations a ${NEWEST} where a.key = $1`, [key]);
  if (!a || !sendsEmail(a.definition.steps)) return null;
  return hasPostalAddress(await readSettings(db)) ? null : NO_POSTAL_ADDRESS;
}

// ---------------------------------------------------------------------------------------------
// Events

type LiveAutomation = { id: string; key: string; name: string; mode: Mode; mode_changed_at: Date | string; version_id: string; definition: Definition };

async function liveAutomations(tx: Tx): Promise<LiveAutomation[]> {
  return tx.query<LiveAutomation>(
    `select a.id, a.key, a.name, a.mode, a.mode_changed_at, v.id as version_id, v.definition
       from spiral.automations a
       join lateral (select id, definition from spiral.automation_versions where automation_id = a.id order by number desc limit 1) v on true
      where a.mode in ('test', 'on') and a.archived_at is null`,
  );
}

async function log(tx: Tx, runId: string, stepId: string | null, kind: string, detail: string, messageId: string | null = null) {
  await tx.query("insert into spiral.automation_run_log (run_id, step_id, kind, detail, message_id) values ($1, $2, $3, $4, $5)", [
    runId,
    stepId,
    kind,
    detail.slice(0, 500),
    messageId,
  ]);
}

async function endRun(
  tx: Tx,
  run: { id: string; person_id: string; test: boolean; automation_name: string },
  status: "done" | "exited" | "failed" | "canceled",
  reason: string | null,
  detail?: string,
) {
  await tx.query("update spiral.automation_runs set status = $2, finished_at = now(), exit_reason = $3, locked_until = null where id = $1 and status = 'active'", [
    run.id,
    status,
    reason,
  ]);
  const words = detail ?? (status === "done" ? "Finished." : reason?.startsWith("stopped by ") ? `S${reason.slice(1)}.` : `Stopped: ${reason ?? status}.`);
  await log(tx, run.id, null, status === "done" ? "done" : status, words);
  if (!run.test)
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'automation_ended', $2::jsonb)", [
      run.person_id,
      JSON.stringify({ automation: run.automation_name, status, reason }),
    ]);
}

export type EventsResult = { status: "busy" | "ok"; processed: number; started: number; stopped: number };

export async function processEvents(deps: EngineDeps, limit = 500): Promise<EventsResult> {
  const { db } = deps;
  const lease = await acquireLease(db, { key: "automation_events_lease", minutes: 2 });
  if (!lease) return { status: "busy", processed: 0, started: 0, stopped: 0 };
  const out: EventsResult = { status: "ok", processed: 0, started: 0, stopped: 0 };
  // An event that fails isn't tried again in this call (the next tick does), and after 3 ticks it's
  // set aside with its error: one bad event never holds up the rest.
  const failed: string[] = [];
  try {
    while (out.processed < limit) {
      const events = await db.query<EventRow>(
        "select * from spiral.automation_events where processed_at is null and not (id::text = any($1::text[])) order by id limit 100",
        [failed],
      );
      if (!events.length) break;
      // Read per batch, and each start checks the mode again under a lock (`stillLive`).
      const autos = await liveAutomations(db);
      for (const e of events) {
        try {
          await db.transaction(async (tx) => {
            const r = await handleEvent(tx, deps, e, autos);
            out.started += r.started;
            out.stopped += r.stopped;
            await tx.query("update spiral.automation_events set processed_at = now(), error = null where id = $1", [e.id]);
          });
        } catch (error) {
          failed.push(String(e.id));
          const message = (error as Error).message.slice(0, 500);
          console.error(`Automations: event ${e.id} (${e.type}) couldn't be handled:`, error);
          await db.query(
            "update spiral.automation_events set attempts = attempts + 1, error = $2, processed_at = case when attempts + 1 >= 3 then now() end where id = $1",
            [e.id, message],
          );
        }
        out.processed++;
      }
      // A long batch keeps its lease (two servers never handle the same events).
      if (!(await renewLease(db, lease))) break;
    }
  } finally {
    await releaseLease(db, lease);
  }
  return out;
}

type ActiveRun = {
  id: string;
  automation_id: string;
  automation_name: string;
  person_id: string;
  subject_key: string;
  test: boolean;
  pc: number;
  started_at: Date | string;
  context: RunContext;
  definition: Definition;
  program: Instruction[];
};

async function handleEvent(tx: Tx, deps: EngineDeps, e: EventRow, autos: LiveAutomation[]): Promise<{ started: number; stopped: number }> {
  let started = 0;
  let stopped = 0;
  const runs = await tx.query<ActiveRun>(
    `select r.id, r.automation_id, a.name as automation_name, r.person_id, r.subject_key, r.test, r.pc, r.started_at, r.context, v.definition, v.program
       from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id join spiral.automation_versions v on v.id = r.version_id
      where r.person_id = $1 and r.status = 'active' for update of r`,
    [e.person_id],
  );

  // 1. Runs this event ends.
  for (const run of runs) {
    const x = eventExit(e, run, run.definition.exits);
    if (x) {
      await endRun(tx, run, "exited", EXIT_WORDS[x]);
      stopped++;
    } else if (goalEvent(e, run, run.definition.goal)) {
      await reachGoal(tx, run);
      stopped++;
    }
  }

  // 2. An appointment that moved or was canceled: its runs follow it.
  const apptId = typeof e.data.appointmentId === "string" ? e.data.appointmentId : null;
  if (apptId && (e.type === "appointment.canceled" || e.type === "appointment.changed")) {
    for (const run of runs.filter((r) => r.subject_key === apptId)) {
      if (e.type === "appointment.canceled") {
        await endRun(tx, run, "exited", EXIT_WORDS.appointment_canceled);
        stopped++;
        continue;
      }
      const startsAt = typeof e.data.startsAt === "string" ? e.data.startsAt : null;
      if (!startsAt) continue;
      // The move carries the meeting as it is now: no place in it means the place was taken off.
      const context: Record<string, unknown> = { ...run.context, startsAt };
      if (typeof e.data.place === "string") context.place = e.data.place;
      else delete context.place;
      // Moved later, past a reminder that already went out ("1 hour before"): back to that reminder,
      // so it and the ones after it go out again for the new time (the confirmation isn't repeated).
      const now = (deps.now ?? (() => new Date()))();
      const again = run.program.findIndex(
        (ins, i) => i < run.pc - 1 && ins.op === "step" && ins.step.type === "before_appointment" && Date.parse(startsAt) - ins.step.minutes * 60_000 > now.getTime(),
      );
      if (again >= 0) {
        await tx.query("update spiral.automation_runs set context = $2::jsonb, pc = $3, next_run_at = $4, due_at = null where id = $1", [
          run.id,
          JSON.stringify(context),
          again,
          now.toISOString(),
        ]);
        await log(tx, run.id, null, "waiting", `The appointment moved to ${moment(new Date(startsAt), deps.timeZone)}: its reminders go out again for the new time.`);
        continue;
      }
      // Waiting on "N minutes before"? Re-time the wait.
      const prev = run.program[run.pc - 1];
      const waitingOn = prev?.op === "step" && prev.step.type === "before_appointment" ? prev.step.minutes : null;
      if (waitingOn !== null) {
        const target = new Date(Date.parse(startsAt) - waitingOn * 60_000);
        await tx.query("update spiral.automation_runs set context = $2::jsonb, next_run_at = $3, due_at = $4 where id = $1", [
          run.id,
          JSON.stringify(context),
          (target > now ? target : now).toISOString(),
          target.toISOString(),
        ]);
        await log(tx, run.id, prev.op === "step" ? prev.step.id : null, "waiting", `The appointment moved: now waiting until ${moment(target, deps.timeZone)}.`);
      } else {
        await tx.query("update spiral.automation_runs set context = $2::jsonb where id = $1", [run.id, JSON.stringify(context)]);
      }
    }
  }

  // 3. Automations this event starts.
  if (!e.starts || e.depth >= MAX_DEPTH) return { started, stopped };
  // A catch-up event (meetings booked before an automation went live) is for that automation only.
  const only = typeof e.data.forAutomation === "string" ? e.data.forAutomation : null;
  const candidates = autos.filter(
    (a) =>
      (!only || a.key === only) &&
      new Date(e.at) >= new Date(a.mode_changed_at) &&
      // Its trigger, or any other way it starts (a sign-up, or a welcome tag).
      startsOf(a.definition).some((t) => t.event === e.type && matches(e.data, t.match)),
  );
  if (!candidates.length) return { started, stopped };
  const [cause] = e.cause_run_id ? await tx.query<{ automation_id: string }>("select automation_id from spiral.automation_runs where id = $1", [e.cause_run_id]) : [];
  const state = await leadState(tx, e.person_id);
  if (!state || state.removed_at || state.origin === "lead_sheet") return { started, stopped };
  for (const a of candidates) {
    if (cause?.automation_id === a.id) continue; // never from its own steps
    if (a.definition.trigger.when && !evaluate(a.definition.trigger.when, withEventPlan(state, e.data), e.data)) continue;
    if (a.definition.oncePerPerson) {
      const [before] = await tx.query("select 1 from spiral.automation_runs where automation_id = $1 and person_id = $2 and test = $3 limit 1", [
        a.id,
        e.person_id,
        a.mode === "test",
      ]);
      if (before) continue;
    }
    if (!(await stillLive(tx, a, e.at))) continue;
    const subject = a.definition.subjectKey ? String(e.data[a.definition.subjectKey] ?? "") : "";
    // The run is as of the moment it was triggered, not the moment this tick got to it: the stage
    // the event moved them to, and its own time (so what happened in between counts).
    const stageAtStart = e.type === "stage.changed" && typeof e.data.to === "string" ? e.data.to : state.stage;
    const context: RunContext = { ...e.data, eventType: e.type, stageAtStart, kindAtStart: state.kind };
    // Something that already happened since the trigger (a sign-up finished, a reply, the card moved
    // back) stops it before it starts.
    if (await alreadyExited(tx, e, a.definition.exits ?? [], context)) continue;
    const [run] = await tx.query<{ id: string }>(
      // started_at is the event's own time, to the microsecond (a JS date would cut it to milliseconds).
      `insert into spiral.automation_runs (automation_id, version_id, person_id, subject_key, test, context, depth, event_id, next_run_at, started_at)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, coalesce((select at from spiral.automation_events where id = $8), $10::timestamptz))
       on conflict (automation_id, person_id, subject_key) where status = 'active' do nothing
       returning id`,
      [
        a.id,
        a.version_id,
        e.person_id,
        subject,
        a.mode === "test",
        JSON.stringify(context),
        e.depth,
        e.id,
        (deps.now ?? (() => new Date()))().toISOString(),
        new Date(e.at).toISOString(),
      ],
    );
    if (!run) continue;
    started++;
    await log(tx, run.id, null, "started", a.mode === "test" ? "Started (Test: nothing will be sent)." : "Started.");
    if (a.mode === "on")
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'automation_started', $2::jsonb)", [
        e.person_id,
        JSON.stringify({ automation: a.name }),
      ]);
  }
  return { started, stopped };
}

/**
 * Whether an event already handled for this lead, from the trigger's moment on, would have ended a
 * run started by `e` (events are handled in order, so these came first but happened after it).
 */
async function alreadyExited(tx: Tx, e: EventRow, exits: Exit[], context: RunContext): Promise<boolean> {
  if (!exits.length) return false;
  const later = await tx.query<EventRow>(
    "select * from spiral.automation_events where person_id = $1 and id <> $2 and at >= $3 and processed_at is not null order by id",
    [e.person_id, e.id, new Date(e.at).toISOString()],
  );
  const pending = { id: "", started_at: e.at, context };
  return later.some((x) => eventExit(x, pending, exits) !== null);
}

/**
 * The automation is still in the mode it was read in, and was in it when the event happened. The
 * row is share-locked, so a switch (`setMode` locks it for update) waits until this run is in, then
 * ends it with the others; a switch that went first is seen here.
 */
async function stillLive(tx: Tx, a: LiveAutomation, at: Date | string): Promise<boolean> {
  const [now] = await tx.query<{ mode: Mode; mode_changed_at: Date | string; archived: boolean }>(
    "select mode, mode_changed_at, archived_at is not null as archived from spiral.automations where id = $1 for share",
    [a.id],
  );
  return Boolean(now) && !now.archived && now.mode === a.mode && new Date(at) >= new Date(now.mode_changed_at);
}

// ---------------------------------------------------------------------------------------------
// Runs

/** "5 minutes", "1 hour", "1 day", "1 day and 2 hours". */
export function duration(minutes: number): string {
  const m = Math.abs(minutes);
  const parts: string[] = [];
  const days = Math.floor(m / 1440);
  const hours = Math.floor((m % 1440) / 60);
  const mins = m % 60;
  if (days) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  if (hours) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
  if (mins) parts.push(`${mins} ${mins === 1 ? "minute" : "minutes"}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "0 minutes");
}

/** "5 minutes before the appointment", "1 day after the appointment", "the start of the appointment". */
export const appointmentOffset = (minutes: number) =>
  minutes === 0 ? "the start of the appointment" : `${duration(minutes)} ${minutes > 0 ? "before" : "after"} the appointment`;

const moment = (at: Date, tz: string) =>
  `${new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: tz }).format(at)}, ${clockLabel(at, tz)}`;

/** When a wait ends: minutes and hours from now; days keep the New York clock time; `at` is a time of day. */
export function waitUntil(step: Extract<Step, { type: "wait" }>, now: Date, timeZone: string): Date {
  let t = step.days ? addWallDays(now, step.days, timeZone) : new Date(now);
  if (step.at) {
    const [h, m] = step.at.split(":").map(Number);
    t = zonedInstant(wallTime(timeZone, t).day, h, m, timeZone);
    if (!step.days && t <= now) t = zonedInstant(addDaysTo(wallTime(timeZone, now).day, 1), h, m, timeZone);
  }
  return new Date(t.getTime() + ((step.hours ?? 0) * 60 + (step.minutes ?? 0)) * 60_000);
}

type ClaimedRun = ActiveRun & { version_id: string; next_run_at: Date | string; due_at: Date | string | null; attempts: number; depth: number };

export type RunDueResult = { claimed: number; steps: number; sent: number; done: number; exited: number; failed: number };

export async function runDue(deps: EngineDeps, opts: { budgetMs?: number; batch?: number } = {}): Promise<RunDueResult> {
  const { db } = deps;
  const clock = deps.now ?? (() => new Date());
  const deadline = Date.now() + (opts.budgetMs ?? 20_000);
  const out: RunDueResult = { claimed: 0, steps: 0, sent: 0, done: 0, exited: 0, failed: 0 };
  const settings = await readSettings(db);
  for (let first = true; first || Date.now() < deadline; first = false) {
    const now = clock();
    const claimed = await db.query<ClaimedRun>(
      `with due as (
         select id from spiral.automation_runs
          where status = 'active' and next_run_at <= $1 and (locked_until is null or locked_until < $1)
          order by next_run_at limit $2 for update skip locked)
       update spiral.automation_runs r set locked_until = $3 from due where r.id = due.id
       returning r.*, (select name from spiral.automations where id = r.automation_id) as automation_name,
                 (select definition from spiral.automation_versions where id = r.version_id) as definition,
                 (select program from spiral.automation_versions where id = r.version_id) as program`,
      [now.toISOString(), opts.batch ?? 20, new Date(now.getTime() + LOCK_MS).toISOString()],
    );
    if (!claimed.length) break;
    out.claimed += claimed.length;
    for (const run of claimed) await advanceRun(deps, run, out, settings.companyAddress);
  }
  return out;
}

type StepOutcome =
  | { kind: "next"; pc: number; dueAt?: Date | null }
  | { kind: "wait"; pc: number; until: Date; dueAt: Date | null }
  | { kind: "defer"; until: Date }
  | { kind: "end"; status: "done" | "exited"; reason: string | null; detail?: string };

/** The run has done its job (the lead has the goal's tag): done, called by the goal's words. */
function goalOutcome(goal: Goal): Extract<StepOutcome, { kind: "end" }> {
  return { kind: "end", status: "done", reason: goalWords(goal).reached, detail: `Done: they were tagged “${goal.tag}”.` };
}

async function reachGoal(tx: Tx, run: ActiveRun) {
  const o = goalOutcome(run.definition.goal!);
  await endRun(tx, run, o.status, o.reason, o.detail);
}

/** Walks one claimed run until it waits, ends, or has taken many steps (then carries on next tick). */
async function advanceRun(deps: EngineDeps, run: ClaimedRun, out: RunDueResult, companyAddress: string) {
  const clock = deps.now ?? (() => new Date());
  let pc = run.pc;
  let dueAt: Date | null = run.due_at ? new Date(run.due_at) : new Date(run.next_run_at);
  // Failures in a row of the step being tried (a step that goes through starts the next one at 0).
  let attemptsSoFar = run.attempts;
  for (let n = 0; n < 50; n++) {
    let outcome: StepOutcome | null = null;
    try {
      outcome = await deps.db.transaction(async (tx) => {
        // Still ours, still here, still active, and the automation still in this run's mode? A meeting
        // that moved since the claim re-timed the run (its context and wait, not always its step):
        // the claim's copy is stale, so let go and take it up again when it's due.
        const [cur] = await tx.query<{ status: string; pc: number; mode: Mode; same: boolean }>(
          `select r.status, r.pc, a.mode, r.context = $2::jsonb as same
             from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id where r.id = $1 for update of r for share of a`,
          [run.id, JSON.stringify(run.context ?? {})],
        );
        if (!cur || cur.status !== "active" || cur.pc !== pc || !cur.same) return null;
        if (cur.mode === "off" || (cur.mode === "test") !== run.test) {
          // Switched while this run was waiting or being claimed (setMode ends the rest itself).
          await tx.query(
            "update spiral.automation_runs set status = 'canceled', finished_at = now(), exit_reason = $2, locked_until = null where id = $1 and status = 'active'",
            [run.id, cur.mode === "off" ? "The automation was switched off." : "The automation changed mode."],
          );
          await log(tx, run.id, null, "canceled", cur.mode === "off" ? "Stopped: the automation was switched off." : "Stopped: the automation changed mode.");
          return null;
        }
        const o = await doInstruction(tx, deps, { ...run, pc }, dueAt, clock(), out, companyAddress);
        if (o.kind === "next") {
          await tx.query("update spiral.automation_runs set pc = $2, due_at = $3, attempts = 0 where id = $1", [run.id, o.pc, (o.dueAt ?? dueAt)?.toISOString() ?? null]);
        } else if (o.kind === "wait") {
          await tx.query("update spiral.automation_runs set pc = $2, next_run_at = $3, due_at = $4, locked_until = null, attempts = 0 where id = $1", [
            run.id,
            o.pc,
            o.until.toISOString(),
            o.dueAt?.toISOString() ?? null,
          ]);
        } else if (o.kind === "defer") {
          await tx.query("update spiral.automation_runs set next_run_at = $2, locked_until = null where id = $1", [run.id, o.until.toISOString()]);
        } else {
          await endRun(tx, run, o.status, o.reason, o.detail);
        }
        return o;
      });
    } catch (error) {
      const message = (error as Error).message.slice(0, 500);
      await deps.db.transaction(async (tx) => {
        const attempts = attemptsSoFar + 1;
        if (attempts >= MAX_ATTEMPTS) {
          await tx.query("update spiral.automation_runs set error = $2 where id = $1", [run.id, message]);
          await endRun(tx, run, "failed", message);
          out.failed++;
        } else {
          await tx.query("update spiral.automation_runs set attempts = $2, error = $3, next_run_at = $4, locked_until = null where id = $1", [
            run.id,
            attempts,
            message,
            new Date(clock().getTime() + RETRY_MS).toISOString(),
          ]);
          await log(tx, run.id, null, "failed", `A step failed and is tried again in 5 minutes: ${message}`);
        }
      });
      return;
    }
    if (!outcome) {
      // Someone else moved it on (a meeting moved re-timed it): let go of the claim, so it runs when
      // it's due, not after this claim's 2 minutes.
      await deps.db.query("update spiral.automation_runs set locked_until = null where id = $1 and status = 'active'", [run.id]);
      return;
    }
    out.steps++;
    attemptsSoFar = 0;
    if (outcome.kind === "next") {
      pc = outcome.pc;
      dueAt = outcome.dueAt ?? dueAt;
      continue;
    }
    if (outcome.kind === "end") out[outcome.status === "done" ? "done" : "exited"]++;
    return;
  }
  // Many steps without a wait: let the next tick carry on (and other runs have their turn).
  await deps.db.query("update spiral.automation_runs set locked_until = null where id = $1", [run.id]);
}

async function doInstruction(tx: Tx, deps: EngineDeps, run: ClaimedRun, dueAt: Date | null, now: Date, out: RunDueResult, companyAddress: string): Promise<StepOutcome> {
  const ins = run.program[run.pc];
  if (!ins) return { kind: "end", status: "done", reason: null };
  if (ins.op === "jump") return { kind: "next", pc: ins.to };
  if (ins.op === "end") return { kind: "end", status: "done", reason: null };

  const found = await leadState(tx, run.person_id);
  if (!found) return { kind: "end", status: "exited", reason: "the lead no longer exists" };
  const state = withEventPlan(found, run.context);
  if (state.removed_at) return { kind: "end", status: "exited", reason: EXIT_WORDS.removed };
  if (goalReached(run.definition.goal, state)) return goalOutcome(run.definition.goal!);

  if (ins.op === "branch") {
    const yes = evaluate(ins.when, state, run.context);
    await log(tx, run.id, ins.stepId, "step", yes ? "Checked: yes." : "Checked: no.");
    return { kind: "next", pc: yes ? run.pc + 1 : ins.elseAt };
  }

  const step = ins.step;
  const next = run.pc + 1;

  if (step.type === "wait") {
    const until = waitUntil(step, now, deps.timeZone);
    await log(tx, run.id, step.id, "waiting", `Waiting until ${moment(until, deps.timeZone)}.`);
    return { kind: "wait", pc: next, until, dueAt: until };
  }
  if (step.type === "before_appointment") {
    const apptId = typeof run.context.appointmentId === "string" ? run.context.appointmentId : null;
    const [appt] = apptId
      ? await tx.query<{ starts_at: Date | string; status: string }>("select starts_at, status from spiral.appointments where id = $1", [apptId])
      : [];
    if (!appt || appt.status === "canceled") return { kind: "end", status: "exited", reason: EXIT_WORDS.appointment_canceled };
    const target = new Date(new Date(appt.starts_at).getTime() - step.minutes * 60_000);
    if (target > now) {
      await log(tx, run.id, step.id, "waiting", `Waiting until ${moment(target, deps.timeZone)} (${appointmentOffset(step.minutes)}).`);
      return { kind: "wait", pc: next, until: target, dueAt: target };
    }
    return { kind: "next", pc: next, dueAt: target };
  }

  // Every action checks first whether the run should stop.
  const exit = await stateExit(tx, run, run.definition.exits, state);
  if (exit) return { kind: "end", status: "exited", reason: EXIT_WORDS[exit] };

  if (step.type === "email" || step.type === "text") {
    // Stopping on a reply only means something if replies were read just now.
    if (run.definition.exits.includes("replied") && deps.mailboxConnected) {
      const checked = await readMarker(tx, "gmail_import_at");
      if (!checked || now.getTime() - Date.parse(checked) > REPLY_CHECK_FRESH_MS) {
        await log(tx, run.id, step.id, "waiting", "Waiting a minute for info@ to be checked for replies first.");
        return { kind: "defer", until: new Date(now.getTime() + REPLY_CHECK_DEFER_MS) };
      }
    }
    const due = dueAt ?? now;
    if (now.getTime() > due.getTime() + step.maxLateMinutes * 60_000) {
      await log(tx, run.id, step.id, "missed", `Not sent: it was due ${moment(due, deps.timeZone)} and is too late now.`);
      return { kind: "next", pc: next };
    }
    const key = deps.encryptionKey;
    const values = automationValues(run.context, deps.timeZone, {
      appUrl: deps.appUrl,
      plan: state.plan,
      sign: key ? (slug) => welcomeToken(run.person_id, slug, key) : undefined,
    });
    if (step.type === "email") {
      if (!state.email) {
        await log(tx, run.id, step.id, "skipped", "Not sent: they have no email address.");
        return { kind: "next", pc: next };
      }
      const id = randomUUID();
      const unsub = deps.appUrl && deps.encryptionKey ? unsubscribeUrls(deps.appUrl, unsubscribeToken(id, deps.encryptionKey)).page : null;
      const composed = composeEmail(step, state, values, {
        unsubscribeUrl: unsub,
        companyAddress,
        logoUrl: deps.appUrl ? `${deps.appUrl.replace(/\/$/, "")}/brand/spiralny-logo@2x.png` : null,
      });
      if (!composed.ok) {
        await log(tx, run.id, step.id, "skipped", `Not sent: ${composed.error}`);
        return { kind: "next", pc: next };
      }
      // Its files, named as the automation names them; one not uploaded fails the step (tried again, then said in the history).
      const files = step.attachments?.length ? await emailAttachments(tx, run.automation_id, run.definition, step.attachments) : [];
      const carrying = files.length ? ` with ${files.map((f) => `“${f.filename}”`).join(" and ")}` : "";
      if (run.test) {
        await log(tx, run.id, step.id, "would_send", `Would email “${composed.email.subject}”${carrying}.`);
        return { kind: "next", pc: next };
      }
      await queueMessage(tx, {
        id,
        personId: run.person_id,
        channel: "email",
        purpose: step.purpose ?? "automated",
        to: state.email.toLowerCase(),
        toName: state.full_name,
        fromAddress: deps.mailFrom,
        fromName: "Spiral NY",
        subject: composed.email.subject,
        bodyText: composed.email.text,
        bodyHtml: composed.email.html,
        senderId: null,
        automationRunId: run.id,
        automationStep: step.id,
        quietHours: "ignore",
        sendAfter: now,
        maxLateAt: new Date(due.getTime() + step.maxLateMinutes * 60_000),
        replyTo: step.replyTo ?? null,
      });
      for (const f of files)
        await tx.query("insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, storage_path) values ($1, $2, $3, $4, $5)", [
          id,
          f.filename,
          f.contentType,
          f.sizeBytes,
          f.storagePath,
        ]);
      await log(tx, run.id, step.id, "sent", `Emailed “${composed.email.subject}”${carrying}.`, id);
      out.sent++;
      return { kind: "next", pc: next };
    }
    const to = toE164(state.phone);
    if (!to) {
      await log(tx, run.id, step.id, "skipped", `Not sent: ${cantText(state.phone)}.`);
      return { kind: "next", pc: next };
    }
    const composed = composeText(step, state, values);
    if (!composed.ok) {
      await log(tx, run.id, step.id, "skipped", `Not sent: ${composed.error}`);
      return { kind: "next", pc: next };
    }
    if (run.test) {
      await log(tx, run.id, step.id, "would_send", `Would text “${clip(composed.text, 80)}”.`);
      return { kind: "next", pc: next };
    }
    const id = await queueMessage(tx, {
      personId: run.person_id,
      channel: "sms",
      purpose: "automated",
      to,
      bodyText: composed.text,
      senderId: null,
      automationRunId: run.id,
      automationStep: step.id,
      quietHours: step.quietHours,
      sendAfter: now,
      maxLateAt: new Date(due.getTime() + step.maxLateMinutes * 60_000),
    });
    await log(tx, run.id, step.id, "sent", `Texted “${clip(composed.text, 80)}”.`, id);
    out.sent++;
    return { kind: "next", pc: next };
  }

  if (step.type === "alert") {
    const composed = composeText({ body: step.text }, state, automationValues(run.context, deps.timeZone));
    const text = composed.ok ? composed.text : step.text;
    if (run.test) await log(tx, run.id, step.id, "would_send", `Would alert the team: “${clip(text, 80)}”.`);
    else {
      await alertTeam(tx, { personId: run.person_id, text });
      await log(tx, run.id, step.id, "sent", `Alerted the team: “${clip(text, 80)}”.`);
    }
    return { kind: "next", pc: next };
  }

  const cause = { runId: run.id, depth: run.depth };
  if (step.type === "add_tag" || step.type === "remove_tag") {
    const adding = step.type === "add_tag";
    if (run.test) {
      await log(tx, run.id, step.id, "step", `Would ${adding ? "add" : "take off"} the tag “${step.tag}”.`);
      return { kind: "next", pc: next };
    }
    const changed = adding ? await addTag(tx, run.person_id, step.tag) : await removeTag(tx, run.person_id, step.tag);
    if (changed) {
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, $2, $3::jsonb)", [
        run.person_id,
        adding ? "tag_added" : "tag_removed",
        JSON.stringify({ tag: step.tag, automation: run.automation_name }),
      ]);
      await emit(tx, { type: adding ? "tag.added" : "tag.removed", personId: run.person_id, data: { tag: step.tag }, cause });
    }
    await log(tx, run.id, step.id, "step", changed ? `${adding ? "Added" : "Took off"} the tag “${step.tag}”.` : `The tag “${step.tag}” was already ${adding ? "on" : "off"}.`);
    return { kind: "next", pc: next };
  }

  if (step.type === "stage") {
    if (step.onlyFrom && !(step.onlyFrom as string[]).includes(state.stage)) {
      await log(tx, run.id, step.id, "skipped", "Stage left as it is.");
      return { kind: "next", pc: next };
    }
    if (state.stage === step.to) return { kind: "next", pc: next };
    if (run.test) {
      await log(tx, run.id, step.id, "step", `Would move them to ${stageLabel(step.to)}.`);
      return { kind: "next", pc: next };
    }
    await tx.query("update spiral.people set stage = $2, stage_changed_at = now(), updated_at = now() where id = $1", [run.person_id, step.to]);
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'stage', $2::jsonb)", [
      run.person_id,
      JSON.stringify({ from: state.stage, to: step.to, reason: "automation", automation: run.automation_name }),
    ]);
    await emit(tx, { type: "stage.changed", personId: run.person_id, data: { from: state.stage, to: step.to, reason: "automation" }, cause });
    await log(tx, run.id, step.id, "step", `Moved them to ${stageLabel(step.to)}.`);
    return { kind: "next", pc: next };
  }

  if (step.type === "task") {
    if (run.test) {
      await log(tx, run.id, step.id, "step", `Would add the task “${step.title}”.`);
      return { kind: "next", pc: next };
    }
    const due = step.dueInDays === undefined ? null : addDaysTo(wallTime(deps.timeZone, now).day, step.dueInDays);
    await tx.query("insert into spiral.lead_tasks (person_id, title, due_on, assigned_to, created_by) values ($1, $2, $3, $4, null)", [
      run.person_id,
      step.title,
      due,
      state.assigned_to,
    ]);
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'task_added', $2::jsonb)", [
      run.person_id,
      JSON.stringify({ title: step.title, automation: run.automation_name }),
    ]);
    const [who] = state.assigned_to
      ? await tx.query<{ name: string | null }>("select coalesce(split_part(nullif(trim(full_name), ''), ' ', 1), email) as name from spiral.profiles where user_id = $1", [state.assigned_to])
      : [];
    await log(tx, run.id, step.id, "step", `Added the task “${step.title}”${who?.name ? ` for ${who.name}.` : " (nobody is assigned to them, so it's for anyone)."}`);
    return { kind: "next", pc: next };
  }

  return { kind: "next", pc: next };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

async function addTag(tx: Tx, personId: string, name: string): Promise<boolean> {
  const tag = name.trim().slice(0, 60);
  await tx.query("insert into spiral.tags (name) select $1 where not exists (select 1 from spiral.tags where lower(name) = lower($1)) on conflict do nothing", [tag]);
  const rows = await tx.query(
    "insert into spiral.person_tags (person_id, tag_id) select $1, id from spiral.tags where lower(name) = lower($2) on conflict do nothing returning tag_id",
    [personId, tag],
  );
  return rows.length > 0;
}

async function removeTag(tx: Tx, personId: string, name: string): Promise<boolean> {
  const rows = await tx.query(
    "delete from spiral.person_tags where person_id = $1 and tag_id in (select id from spiral.tags where lower(name) = lower($2)) returning tag_id",
    [personId, name.trim()],
  );
  return rows.length > 0;
}

/** Stops one run by hand (from the lead's record). */
export async function stopRunByHand(db: Db, runId: string, actorName: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [run] = await tx.query<{ id: string; person_id: string; test: boolean; automation_name: string }>(
      `select r.id, r.person_id, r.test, a.name as automation_name from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id
        where r.id = $1 and r.status = 'active' for update of r`,
      [runId],
    );
    if (!run) return false;
    await endRun(tx, run, "canceled", `stopped by ${actorName}`);
    return true;
  });
}

export type { LeadState };

/**
 * A meeting HighLevel imported that Google Calendar also has (HighLevel's calendar mirrored
 * Marcel's): Google's copy is the one that counts, here as on the lead's page.
 */
const NOT_A_TWIN = (a: string) =>
  `not (${a}.source = 'highlevel' and exists (select 1 from spiral.appointments g where g.source = 'google' and g.person_id = ${a}.person_id
                                               and abs(extract(epoch from g.starts_at - ${a}.starts_at)) < 60))`;

/** Meetings still to come, each once, for leads still in Leads. */
const UPCOMING = `select a.id, a.person_id, a.starts_at, a.location from spiral.appointments a join spiral.people p on p.id = a.person_id
                   where a.status in ('booked', 'confirmed') and a.starts_at > now() and p.removed_at is null and ${NOT_A_TWIN("a")}`;

/**
 * The meetings "Start it for them" would start this automation for, in its current mode: upcoming,
 * and not already in it (a run of the same kind, live or test, for that meeting, ended or not).
 */
async function meetingsToCatchUp(tx: Tx, automationId: string, key: string, test: boolean) {
  return tx.query<{ id: string; person_id: string; starts_at: Date | string; location: string | null }>(
    `select m.* from (${UPCOMING}) m
      where not exists (select 1 from spiral.automation_runs r where r.automation_id = $1 and r.test = $2 and r.subject_key = m.id::text)
        and not exists (select 1 from spiral.automation_events e where e.processed_at is null and e.type = 'appointment.booked'
                          and e.data->>'appointmentId' = m.id::text and e.data->>'forAutomation' = $3)
      order by m.starts_at`,
    [automationId, test, key],
  );
}

/** How many booked meetings an automation could still be started for (offered on going live). */
export async function meetingsForCatchUp(db: Db, key: string): Promise<number> {
  const [a] = await db.query<{ id: string; mode: Mode; event: string }>(
    `select a.id, a.mode, v.definition->'trigger'->>'event' as event from spiral.automations a
       join lateral (select definition from spiral.automation_versions where automation_id = a.id order by number desc limit 1) v on true
      where a.key = $1 and a.archived_at is null`,
    [key],
  );
  if (!a || a.mode === "off" || a.event !== "appointment.booked") return 0;
  return (await meetingsToCatchUp(db, a.id, key, a.mode === "test")).length;
}

/**
 * Going live (Test or On) with an automation that starts when a meeting is booked: the meetings
 * booked before then are started too, as if just booked, for this automation only. Its own checks
 * still apply (a lead, not an agent), and a meeting already in it isn't started twice.
 */
export async function catchUpMeetings(db: Db, key: string): Promise<{ ok: true; queued: number } | { ok: false; error: string }> {
  return db.transaction(async (tx) => {
    const [a] = await tx.query<{ id: string; mode: Mode; event: string }>(
      `select a.id, a.mode, v.definition->'trigger'->>'event' as event from spiral.automations a
         join lateral (select definition from spiral.automation_versions where automation_id = a.id order by number desc limit 1) v on true
        where a.key = $1 and a.archived_at is null for update of a`,
      [key],
    );
    if (!a) return { ok: false, error: "That automation doesn't exist." };
    if (a.mode === "off") return { ok: false, error: "Switch it to Test or On first." };
    if (a.event !== "appointment.booked") return { ok: false, error: "Only an automation started by a booked meeting can catch up on meetings." };
    const rows = await meetingsToCatchUp(tx, a.id, key, a.mode === "test");
    for (const r of rows)
      await emit(tx, {
        type: "appointment.booked",
        personId: r.person_id,
        data: { appointmentId: r.id, startsAt: new Date(r.starts_at).toISOString(), ...(r.location ? { place: r.location } : {}), forAutomation: key },
      });
    return { ok: true, queued: rows.length };
  });
}
