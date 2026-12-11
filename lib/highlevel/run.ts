/**
 * The HighLevel import, run a slice at a time. A run (spiral.highlevel_runs) goes through phases,
 * each a series of small steps (one HighLevel page, or one contact) that save where they got to,
 * so a deploy, a timeout or HighLevel's daily limit only pauses it and the next slice carries on.
 * One run at a time, across servers (a database lease, and a unique index on running runs).
 *
 *   preview  reads every contact (the archive and opt-outs) and what happened with each, and
 *            works out who would come across and where they'd land. Changes nothing in Leads
 *            except adding HighLevel's opt-outs.
 *   import   does the same (or reuses a preview from the last 6 hours), then brings people over
 *            with their notes, emails, texts, calls, appointments, form answers and files.
 *   changes  the same, for what changed since the last run (every 10 minutes until cutover).
 *
 * Reads only: lib/sources/highlevel.ts refuses anything that could change HighLevel.
 */
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { optOutIntent } from "@/lib/messaging/inbound";
import { suppress } from "@/lib/messaging/outbox";
import { toE164 } from "@/lib/phone";
import { acquireLease, readMarker, releaseLease, renewLease, writeMarker } from "@/lib/sync/lease";
import type { HighLevelClient, HlEvent } from "@/lib/sources/highlevel";
import { HighLevelAuthError, HighLevelBudgetError, HighLevelRefused } from "@/lib/sources/highlevel";
import { HttpError } from "@/lib/sources/http";
import { fileKey, type Storage } from "@/lib/storage";
import { createHash, randomUUID } from "node:crypto";
import {
  activeLately,
  appointmentStatus,
  eventTime,
  factsFromEvent,
  factsFromMessage,
  fieldTarget,
  messageFrom,
  placement,
  reachedThem,
  reasonsFor,
  skippedKind,
  type Facts,
  type ImportedMessage,
} from "./map";
import {
  attachCopied,
  addFacts,
  collect,
  countImportedContact,
  queueMessageFiles,
  saveAppointment,
  saveContacts,
  saveMessages,
  saveNotes,
  saveSubmission,
  settleConversations,
  swapStagedFacts,
  teamFor,
  upsertImportedPerson,
} from "./store";
import { isOwnAddress } from "./rules";
import type { ArchiveRow, Counts, Phase, Ref, RunCursor, RunKind, RunRow } from "./types";

export type ImportDeps = {
  db: Db;
  hl: HighLevelClient;
  storage: Storage | null;
  timeZone: string;
  now?: () => Date;
  /** How long to wait after the nth error in a row before the next try (a network blip). */
  retryWait?: (attempt: number) => number;
};

const LEASE = { key: "highlevel_lease", minutes: 3 };
export const CHANGES_MARKER = "highlevel_changes_since";
/** A preview this recent is reused by "Bring them over" instead of reading everything again. */
const PREVIEW_FRESH_HOURS = 6;
/** How far back a change check reaches before the last one (HighLevel's search index lags). */
const OVERLAP_MS = 15 * 60_000;
/** HighLevel's account began in January 2025; nothing in it is older than this. */
const BEGINNING = "2024-01-01";

const FULL: Phase[] = ["reference", "contacts", "signals", "reasons", "people", "messages", "records", "files", "finish"];
/** A file is tried this many times (10 minutes, then an hour apart) before it's given up on. */
const FILE_TRIES = 3;
/** Attempts for a file Spiral OS refused to read from: never tried again, even by a full read. */
const FILE_REFUSED = 99;

// ---------------------------------------------------------------------------------------------
// Runs

function rowOf(r: Record<string, unknown>): RunRow {
  return {
    ...(r as unknown as RunRow),
    id: Number(r.id),
    cursor: (r.cursor as RunCursor) ?? {},
    progress: (r.progress as RunRow["progress"]) ?? {},
    counts: (r.counts as Counts) ?? {},
  };
}

export async function currentRun(db: Pick<Db, "query">): Promise<RunRow | null> {
  const [r] = await db.query<Record<string, unknown>>("select * from spiral.highlevel_runs where status in ('running', 'paused') order by started_at desc limit 1");
  return r ? rowOf(r) : null;
}

export async function lastRuns(db: Pick<Db, "query">, limit = 5): Promise<RunRow[]> {
  return (await db.query<Record<string, unknown>>("select * from spiral.highlevel_runs order by started_at desc limit $1", [limit])).map(rowOf);
}

export type StartResult = { ok: true; runId: number } | { ok: false; error: string };

/**
 * Starts a run unless one is already going. An import reuses a check from the last six hours
 * unless `full` asks it to read everything again (before cutover, or after a rule changed).
 */
export async function startRun(db: Db, kind: RunKind, startedBy: string | null, opts: { full?: boolean } = {}): Promise<StartResult> {
  try {
    return await startRunIn(db, kind, startedBy, opts);
  } catch (e) {
    // Two servers started one at the same moment: the unique index let only one through.
    if ((e as { code?: string }).code === "23505") return { ok: false, error: "HighLevel is being read right now. Wait for it to finish." };
    throw e;
  }
}

async function startRunIn(db: Db, kind: RunKind, startedBy: string | null, opts: { full?: boolean }): Promise<StartResult> {
  return db.transaction(async (tx) => {
    const [busy] = await tx.query<{ kind: string; status: string }>("select kind, status from spiral.highlevel_runs where status in ('running', 'paused') limit 1 for update");
    if (busy) return { ok: false, error: busy.status === "paused" ? "An import is paused; resume or stop it first." : "HighLevel is being read right now. Wait for it to finish." };
    let plan: Phase[] = kind === "preview" ? ["reference", "contacts", "signals", "reasons"] : FULL;
    let since: string | undefined;
    let basis: string | undefined;
    if (kind === "import" && !opts.full) {
      // The newest finished read, if it's recent and nothing started since has wiped what it found
      // (a full read clears every contact's facts as its signals begin; a stopped one leaves them empty).
      const [fresh] = await tx.query<{ basis: string | Date }>(
        `select coalesce((r.cursor->>'basis')::timestamptz, r.started_at) as basis from spiral.highlevel_runs r
          where r.kind in ('preview', 'import', 'changes') and r.status = 'done' and r.finished_at > now() - make_interval(hours => $1)
            and not exists (select 1 from spiral.highlevel_runs later where later.started_at > r.started_at and later.status <> 'done'
                              and later.cursor->'plan' ? 'signals' and later.cursor->>'since' is null)
          order by r.started_at desc limit 1`,
        [PREVIEW_FRESH_HOURS],
      );
      if (fresh) {
        plan = ["reference", "people", "messages", "records", "files", "finish"];
        basis = new Date(fresh.basis).toISOString();
      }
    }
    if (kind === "changes") {
      const marker = await readMarker(tx, CHANGES_MARKER);
      if (!marker) return { ok: false, error: "Bring people over from HighLevel first." };
      since = new Date(Date.parse(marker) - OVERLAP_MS).toISOString();
    }
    // A full read gives the files that gave up after passing failures another go.
    if (kind === "import" && plan === FULL)
      await tx.query(`update spiral.highlevel_file_queue set attempts = 0, retry_at = null where copied_at is null and attempts between 1 and ${FILE_TRIES}`);
    const [row] = await tx.query<{ id: number }>(
      "insert into spiral.highlevel_runs (kind, phase, cursor, started_by) values ($1, $2, $3::jsonb, $4) returning id",
      [kind, plan[0], JSON.stringify({ plan, since, basis }), startedBy],
    );
    return { ok: true, runId: Number(row.id) };
  });
}

/** Stops a running or paused run where it is (what it already copied stays). */
export async function stopRun(db: Pick<Db, "query">): Promise<void> {
  await db.query("update spiral.highlevel_runs set status = 'error', error = 'Stopped.', finished_at = now() where status in ('running', 'paused')");
}

/**
 * Saves where the run got to. A run someone stopped in the meantime stays stopped: the save
 * changes nothing and says so, and the slice ends.
 */
async function save(db: Pick<Db, "query">, run: RunRow): Promise<boolean> {
  const rows = await db.query(
    `update spiral.highlevel_runs set status = $2, phase = $3, cursor = $4::jsonb, progress = $5::jsonb, counts = $6::jsonb, error = $7,
            heartbeat_at = now(), finished_at = case when $2 in ('done', 'error') then now() end
      where id = $1 and status in ('running', 'paused')
      returning id`,
    [run.id, run.status, run.phase, JSON.stringify(run.cursor), JSON.stringify(run.progress), JSON.stringify(run.counts), run.error],
  );
  if (!rows.length) {
    run.status = "error";
    run.error = "Stopped.";
  }
  return rows.length > 0;
}

export type SliceResult = { status: "idle" | "busy" | "running" | "done" | "paused" | "error"; runId?: number };

/**
 * Works on the current run for up to `budgetMs`, then saves and returns. Safe to call often and
 * from several servers: only the lease holder works.
 */
export async function runSlice(deps: ImportDeps, budgetMs: number): Promise<SliceResult> {
  const { db } = deps;
  const lease = await acquireLease(db, LEASE);
  if (!lease) return { status: "busy" };
  const clock = deps.now ?? (() => new Date());
  try {
    const run = await currentRun(db);
    if (!run) return { status: "idle" };
    if (run.status === "paused") {
      if (run.cursor.resumeAfter && Date.parse(run.cursor.resumeAfter) > clock().getTime()) return { status: "paused", runId: run.id };
      run.status = "running";
      run.error = null;
      delete run.cursor.resumeAfter;
    }
    const deadline = Date.now() + budgetMs;
    const ctx = await contextFor(deps, run);
    // At least one step per slice, however short the budget.
    for (let first = true; run.status === "running" && (first || Date.now() < deadline); first = false) {
      try {
        const finished = await PHASES[run.phase ?? "reference"](ctx);
        run.cursor.errors = 0;
        if (finished) advance(run);
      } catch (e) {
        if (e instanceof HighLevelBudgetError) {
          run.status = "paused";
          run.error = e.message;
          // When HighLevel says the day's window resets (at least 5 minutes, at most a day away).
          const wait = Math.min(Math.max(e.resetInMs ?? 60 * 60_000, 5 * 60_000), 24 * 3600_000);
          run.cursor.resumeAfter = new Date(clock().getTime() + wait).toISOString();
        } else if (e instanceof HighLevelAuthError) {
          run.status = "error";
          run.error = e.message;
        } else {
          run.cursor.errors = (run.cursor.errors ?? 0) + 1;
          run.error = (e as Error).message.slice(0, 500);
          if (run.cursor.errors >= 3) run.status = "error";
          else {
            await save(db, run);
            // Give whatever went wrong a moment before the next slice tries again.
            const wait = (deps.retryWait ?? ((n: number) => 5_000 * n))(run.cursor.errors);
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            break;
          }
        }
      }
      if (!(await save(db, run))) break;
      // A step that ran past the lease (a long wait on HighLevel): another server may hold it now.
      if (!(await renewLease(db, lease))) break;
    }
    return { status: run.status, runId: run.id };
  } finally {
    await releaseLease(db, lease);
  }
}

function advance(run: RunRow) {
  const plan = run.cursor.plan ?? FULL;
  const i = plan.indexOf(run.phase ?? "reference");
  const next = plan[i + 1];
  // Paging state belongs to one phase.
  const { ref, plan: p, since, basis } = run.cursor;
  run.cursor = { ref, plan: p, since, basis };
  run.progress = {};
  if (next) run.phase = next;
  else {
    run.status = "done";
    run.error = null;
  }
}

// ---------------------------------------------------------------------------------------------
// Phases

type Ctx = Omit<ImportDeps, "now"> & { run: RunRow; now: Date; dayLabel: (iso: string) => string };

async function contextFor(deps: ImportDeps, run: RunRow): Promise<Ctx> {
  const { now: clock, ...rest } = deps;
  const fmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: deps.timeZone });
  return { ...rest, run, now: (clock ?? (() => new Date()))(), dayLabel: (iso: string) => fmt.format(new Date(iso)) };
}

const add = (c: Counts, key: keyof Counts, n = 1) => {
  (c as Record<string, number>)[key] = ((c as Record<string, number>)[key] ?? 0) + n;
};
const addIn = (c: Counts, key: "reasons" | "stages" | "landed" | "skipped", sub: string, n = 1) => {
  const o = ((c[key] ??= {}) as Record<string, number>);
  o[sub] = (o[sub] ?? 0) + n;
};

const PHASES: Record<Phase, (ctx: Ctx) => Promise<boolean>> = {
  reference,
  contacts,
  signals,
  reasons,
  people,
  messages,
  records,
  files,
  finish,
};

/** HighLevel's users, custom fields, pipeline stages, calendars and forms, by id. */
async function reference(ctx: Ctx): Promise<boolean> {
  const { hl } = ctx;
  const [users, fields, pipelines, calendars, forms] = [await hl.users(), await hl.customFields(), await hl.pipelines(), await hl.calendars(), await hl.forms()];
  const ref: Ref = {
    locationId: hl.locationId,
    users: Object.fromEntries(users.filter((u) => u.id).map((u) => [u.id, { name: (u.name || [u.firstName, u.lastName].filter(Boolean).join(" ")).trim() || null, email: u.email ?? null }])),
    fields: Object.fromEntries(fields.filter((f) => f.id && f.documentType !== "folder").map((f) => [f.id, { name: (f.name ?? "").trim(), target: fieldTarget(f) }])),
    stages: Object.fromEntries(pipelines.flatMap((p) => (p.stages ?? []).map((s) => [s.id, s.name] as const))),
    calendars: Object.fromEntries(calendars.map((c) => [c.id, c.name])),
    forms: Object.fromEntries(forms.map((f) => [f.id, f.name.trim()])),
  };
  ctx.run.cursor.ref = ref;
  return true;
}

const refOf = (ctx: Ctx) => {
  if (!ctx.run.cursor.ref) throw new Error("HighLevel's reference data wasn't read.");
  return ctx.run.cursor.ref;
};

/**
 * The day before `since`, as YYYY-MM-DD: HighLevel's form answers filter by a date with no time or
 * zone, which it may read on New York's clock (hours behind UTC). A day early covers either reading;
 * what's read twice is saved once (keyed by HighLevel's ids).
 */
export const dayBefore = (since: string) => new Date(Date.parse(since) - 86_400_000).toISOString().slice(0, 10);

/** Every contact (or, for a change check, those changed since): the archive and opt-outs. */
async function contacts(ctx: Ctx): Promise<boolean> {
  const { run, hl, db } = ctx;
  const since = run.cursor.since;
  const page = await hl.searchContacts({
    searchAfter: run.cursor.after,
    pageLimit: 500,
    filters: since ? [{ field: "dateUpdated", operator: "range", value: { gte: since } }] : undefined,
    sort: [{ field: since ? "dateUpdated" : "dateAdded", direction: "asc" }],
  });
  if (!page.contacts.length) return true;
  const r = await db.transaction((tx) => saveContacts(tx, page.contacts, refOf(ctx)));
  add(run.counts, "contacts", page.contacts.length);
  add(run.counts, "optOutsAdded", r.added);
  add(run.counts, "optOutsRemoved", r.removed);
  run.cursor.after = page.contacts[page.contacts.length - 1].searchAfter;
  run.progress = { done: (run.progress.done ?? 0) + page.contacts.length, total: Math.max(page.total, (run.progress.done ?? 0) + page.contacts.length) };
  return page.contacts.length < 500 || !run.cursor.after?.length;
}

/**
 * What happened with each contact: the forms they filled, their opportunity, their appointments,
 * and their texts and calls (HighLevel's whole message export, emails aside). Steps: forms, opps,
 * events, texts. A full read starts from nothing; a change check adds to what's known.
 */
async function signals(ctx: Ctx): Promise<boolean> {
  const { run, hl, db, now } = ctx;
  const ref = refOf(ctx);
  const since = run.cursor.since;
  const step = run.cursor.step ?? "start";
  const facts = new Map<string, Facts>();

  // A full read gathers facts apart and swaps them in at the end (a stop part-way keeps the old ones).
  const staged = !since;
  if (step === "start") {
    if (staged) await db.query("update spiral.highlevel_contacts set facts_next = '{}'::jsonb");
    run.cursor.step = "forms";
    run.cursor.page = 1;
    return false;
  }
  if (step === "forms") {
    const page = run.cursor.page ?? 1;
    const r = await hl.formSubmissions({ page, limit: 100, startAt: since ? dayBefore(since) : BEGINNING });
    for (const s of r.submissions) {
      const name = (s.formId && ref.forms[s.formId]) || "a form";
      collect(facts, s.contactId, { forms: [name], ...(/welcome/i.test(name) ? { welcome: true } : {}) });
    }
    await addFacts(db, facts, staged);
    run.progress = { done: (page - 1) * 100 + r.submissions.length, total: r.total };
    if (r.submissions.length < 100) {
      run.cursor.step = "opps";
      run.cursor.page = 1;
    } else run.cursor.page = page + 1;
    return false;
  }
  if (step === "opps") {
    const page = run.cursor.page ?? 1;
    const r = await hl.opportunities({ page, limit: 100 });
    for (const o of r.opportunities) {
      // The newest of its stage moving, its status changing (won or lost moves no stage) and its
      // making. Any edit (updatedAt: a bulk reassignment, a value filled in) is no sign of the lead,
      // so it stands in only when HighLevel gives neither change time.
      const valid = (v: string | null | undefined): v is string => Boolean(v) && !Number.isNaN(Date.parse(v!));
      const moves = [o.lastStatusChangeAt, o.lastStageChangeAt].filter(valid);
      const at = [...moves, ...(moves.length ? [] : [o.updatedAt]), o.createdAt].filter(valid).sort((x, y) => Date.parse(y) - Date.parse(x))[0];
      if (at) collect(facts, o.contactId, { opp: { stage: (o.pipelineStageId && ref.stages[o.pipelineStageId]) || "Unknown stage", status: o.status ?? "open", at: new Date(at).toISOString() } });
    }
    await addFacts(db, facts, staged);
    run.progress = { done: (page - 1) * 100 + r.opportunities.length, total: r.total };
    if (r.opportunities.length < 100) {
      run.cursor.step = "events";
      run.cursor.cal = 0;
      run.cursor.win = 0;
    } else run.cursor.page = page + 1;
    return false;
  }
  if (step === "events") {
    const cals = Object.keys(ref.calendars);
    const windows = eventWindows(since, now);
    const cal = run.cursor.cal ?? 0;
    const win = run.cursor.win ?? 0;
    if (cal >= cals.length) {
      run.cursor.step = "texts";
      run.cursor.next = null;
      return false;
    }
    const events = await hl.calendarEvents({ calendarId: cals[cal], ...windows[win] });
    for (const e of events) collect(facts, e.contactId, factsFromEvent(e, now, ctx.timeZone));
    await addFacts(db, facts, staged);
    if (win + 1 < windows.length) run.cursor.win = win + 1;
    else {
      run.cursor.cal = cal + 1;
      run.cursor.win = 0;
    }
    run.progress = { done: cal * windows.length + win + 1, total: cals.length * windows.length };
    return false;
  }
  if (step === "mail") {
    // The last year of email (a change check: since the last one): the team writing by hand,
    // HighLevel's appointment confirmations, and replies. A change check also marks the people
    // they belong to, so their emails are copied again.
    const startDate = since ?? new Date(now.getTime() - 365 * 86_400_000).toISOString();
    const r = await hl.exportMessages({ channel: "Email", cursor: run.cursor.next, limit: 100, startDate, sortBy: "createdAt", sortOrder: "asc" });
    const touched = new Set<string>();
    for (const raw of r.messages) {
      const m = messageFrom(raw);
      if (!m || !raw.contactId) continue;
      touched.add(raw.contactId);
      collect(facts, raw.contactId, factsFromMessage(m, false));
    }
    const finished = !r.nextCursor || r.messages.length === 0;
    // The last page's facts and the swap together: never one without the other.
    await db.transaction(async (tx) => {
      await addFacts(tx, facts, staged);
      if (finished && staged) await swapStagedFacts(tx);
    });
    if (since && touched.size) await db.query("update spiral.highlevel_contacts set read_at = now() where contact_id = any($1::text[])", [[...touched]]);
    run.progress = { done: (run.progress.done ?? 0) + r.messages.length, total: r.total };
    run.cursor.next = r.nextCursor;
    return finished;
  }
  // Texts and calls (and the kinds left behind, counted).
  const r = await hl.exportMessages({ cursor: run.cursor.next, limit: 500, startDate: since, sortBy: "createdAt", sortOrder: "asc" });
  for (const raw of r.messages) {
    const m = messageFrom(raw);
    if (!m) continue;
    collect(facts, raw.contactId, factsFromMessage(m, m.channel === "sms" && m.direction === "in" && optOutIntent(null, m.bodyText ?? "") === "stop"));
  }
  await addFacts(db, facts, staged);
  run.progress = { done: (run.progress.done ?? 0) + r.messages.length, total: r.total };
  run.cursor.next = r.nextCursor;
  if (!r.nextCursor || r.messages.length === 0) {
    run.cursor.step = "mail";
    run.cursor.next = null;
    run.progress = {};
  }
  return false;
}

/** Year-long windows from HighLevel's start to a year ahead (a change check: the last two months and the year ahead). */
export function eventWindows(since: string | undefined, now: Date): { startTime: number; endTime: number }[] {
  const end = now.getTime() + 366 * 86_400_000;
  let start = since ? now.getTime() - 62 * 86_400_000 : Date.parse(`${BEGINNING}T00:00:00Z`);
  const out: { startTime: number; endTime: number }[] = [];
  while (start < end) {
    const stop = Math.min(start + 365 * 86_400_000, end);
    out.push({ startTime: start, endTime: stop });
    start = stop;
  }
  return out;
}

/** Who comes across and why, and where they'd land (counted for the preview). */
async function reasons(ctx: Ctx): Promise<boolean> {
  const { run, db, now } = ctx;
  const after = run.cursor.last ?? "";
  const since = run.cursor.since ? run.started_at : null;
  const rows = await db.query<ArchiveRow>(
    `select * from spiral.highlevel_contacts where contact_id > $1 ${since ? "and read_at >= $2" : ""} order by contact_id limit 2000`,
    since ? [after, new Date(since).toISOString()] : [after],
  );
  if (!rows.length) return true;
  // Selected people Spiral OS already has (by email or phone): their records gain HighLevel's history.
  const known = new Set(
    (
      await db.query<{ contact_id: string }>(
        `select h.contact_id from spiral.highlevel_contacts h
          where h.contact_id = any($1::text[]) and h.person_id is null
            and exists (select 1 from spiral.people p where p.origin <> 'lead_sheet'
                         and ((h.email is not null and lower(p.email) = h.email)
                           or (h.phone is not null and p.phone = case when h.phone ~ '^\\+1[0-9]{10}$' then substr(h.phone, 3) else ltrim(h.phone, '+') end)))`,
        [rows.map((r) => r.contact_id)],
      )
    ).map((r) => r.contact_id),
  );
  // Spiral NY's own addresses (the team, shared inboxes) are never leads.
  const team = new Set(
    [
      ...Object.values(refOf(ctx).users).map((u) => u.email?.toLowerCase()),
      ...(await db.query<{ email: string | null }>("select lower(email) as email from spiral.profiles")).map((p) => p.email),
    ].filter((e): e is string => Boolean(e)),
  );
  const updates: { contact_id: string; reasons: string[] }[] = [];
  for (const row of rows) {
    if (isOwnAddress(row.email, team)) {
      if (row.reasons?.length) updates.push({ contact_id: row.contact_id, reasons: [] });
      add(run.counts, "ownAddresses");
      continue;
    }
    const reach = Boolean(row.email || row.phone);
    const lastActive = row.last_activity ? new Date(row.last_activity).toISOString() : null;
    const would = reasonsFor({ tags: row.tags }, row.facts ?? {});
    const r = reach ? would : [];
    if (!reach && (would.length || activeLately(lastActive, now))) add(run.counts, "noReach");
    else if (reach && !would.length && activeLately(lastActive, now)) add(run.counts, "activeOnly");
    if (r.length) {
      add(run.counts, "selected");
      for (const k of r) addIn(run.counts, "reasons", k);
      if (known.has(row.contact_id)) add(run.counts, "alreadyInLeads");
      else if (!row.person_id && run.kind === "preview") {
        const p = placement({ tags: row.tags, lastActivity: lastActive }, row.facts ?? {}, row.opted_out, now, ctx.dayLabel);
        addIn(run.counts, "stages", p.stage);
      }
    }
    if (JSON.stringify(r) !== JSON.stringify(row.reasons ?? [])) updates.push({ contact_id: row.contact_id, reasons: r });
  }
  if (updates.length)
    await db.query(
      `update spiral.highlevel_contacts h set reasons = array(select jsonb_array_elements_text(r.reasons))
         from jsonb_to_recordset($1::jsonb) as r(contact_id text, reasons jsonb) where h.contact_id = r.contact_id`,
      [JSON.stringify(updates)],
    );
  run.cursor.last = rows[rows.length - 1].contact_id;
  run.progress = { done: (run.progress.done ?? 0) + rows.length, total: run.counts.contacts ?? run.progress.total };
  return rows.length < 2000;
}

/** How many contacts are read from HighLevel side by side in one step (their writes stay one by one). */
const PEOPLE_BATCH = 6;

/** One contact's notes and emails from HighLevel (notes and the first page of emails side by side). */
/**
 * A contact's notes and emails (in full the first time, else since a day before the last sync).
 * `texts`: their texts and calls in full too, for someone a change check brings over for the first
 * time: the messages step of a change check reads only what's new, and their conversation would
 * start with a reply to nothing.
 */
async function readPerson(hl: Ctx["hl"], row: ArchiveRow, opts: { texts: boolean }) {
  const startDate = row.synced_at ? new Date(Date.parse(String(row.synced_at)) - 86_400_000).toISOString() : undefined;
  const all = async (channel: "Email" | "SMS" | "Call") => {
    const out: ImportedMessage[] = [];
    let cursor: string | null = null;
    for (;;) {
      const current = await hl.exportMessages({ contactId: row.contact_id, channel, cursor, limit: 100, sortBy: "createdAt", sortOrder: "asc", startDate });
      for (const raw of current.messages) {
        const m = messageFrom(raw);
        if (m) out.push(m);
      }
      if (!current.messages.length || !current.nextCursor) break;
      cursor = current.nextCursor;
    }
    return out;
  };
  const [notes, emails, texts, calls] = await Promise.all([
    hl.notes(row.contact_id),
    all("Email"),
    opts.texts ? all("SMS") : Promise.resolve([]),
    opts.texts ? all("Call") : Promise.resolve([]),
  ]);
  // Once each (one message in two answers would be two rows for one id).
  const byId = new Map<string, ImportedMessage>();
  for (const m of [...texts, ...calls]) if (!emails.some((e) => e.providerId === m.providerId)) byId.set(m.providerId, m);
  return { notes, emails, others: [...byId.values()].sort((a, b) => a.at.getTime() - b.at.getTime()) };
}

/**
 * A few contacts per step: their notes and emails read from HighLevel side by side, then each
 * person, their tags, fields, notes and emails written in one transaction of their own. A full
 * import takes everyone selected who isn't over yet; a change check takes those whose record or
 * facts changed.
 */
async function people(ctx: Ctx): Promise<boolean> {
  const { run, db, hl, now } = ctx;
  const ref = refOf(ctx);
  const since = run.cursor.since;
  // Never one HighLevel said it no longer has (`gone_at`), until its contact list shows it again.
  const where = since
    ? "cardinality(reasons) > 0 and gone_at is null and (person_id is null or read_at >= $2 or synced_at is null)"
    : "cardinality(reasons) > 0 and gone_at is null and (person_id is null or synced_at is null or synced_at < $2)";
  const args = [run.cursor.last ?? "", new Date(run.started_at).toISOString()];
  if (!run.progress.total) {
    const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from spiral.highlevel_contacts where ${where} and contact_id > $1`, args);
    run.progress = { done: 0, total: n };
  }
  const rows = await db.query<ArchiveRow>(`select * from spiral.highlevel_contacts where ${where} and contact_id > $1 order by contact_id limit ${PEOPLE_BATCH}`, args);
  if (!rows.length) return true;

  // A contact HighLevel no longer has (deleted or merged since: its notes answer 4xx) is counted and
  // skipped like one that can't be saved; a refused token, the day's budget or a network failure
  // still stop the step as before.
  const read = await Promise.all(
    rows.map((row) =>
      readPerson(hl, row, { texts: Boolean(since) && !row.synced_at }).catch((e) => {
        if (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 429) return e;
        throw e;
      }),
    ),
  );
  const team = await teamFor(db, ref);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const got = read[i];
    if (got instanceof Error) {
      add(run.counts, "failed");
      console.error(`HighLevel import: contact ${row.contact_id} couldn't be read (${got.message}); skipped.`);
      // Set aside only when HighLevel says it no longer has the contact (404, 410, or "Contact not
      // found"): any other refusal is tried again by the next check.
      if (got instanceof HttpError && (got.status === 404 || got.status === 410 || /not found/i.test(got.body)))
        await db.query("update spiral.highlevel_contacts set gone_at = now() where contact_id = $1", [row.contact_id]);
      run.cursor.last = row.contact_id;
      run.progress = { done: (run.progress.done ?? 0) + 1, total: run.progress.total };
      continue;
    }
    const { notes, emails, others } = got;
    let facts: Facts = row.facts ?? {};
    for (const m of emails) facts = { ...facts, ...mergeEmailFacts(facts, m) };
    const p = placement({ tags: row.tags, lastActivity: row.last_activity ? new Date(row.last_activity).toISOString() : null }, facts, row.opted_out, now, ctx.dayLabel);
    // One contact that can't be saved (a value the database refuses, an email someone else holds)
    // is noted and skipped; it never stops the import or the change checks after it.
    try {
    await db.transaction(async (tx) => {
      const existedBefore = row.person_id
        ? Boolean((await tx.query("select 1 from spiral.people where id = $1 and created_at < $2", [row.person_id, new Date(run.started_at).toISOString()]))[0])
        : false;
      const r = await upsertImportedPerson(tx, row, { ref, team, placement: p, facts });
      if (r.created) {
        add(run.counts, "peopleNew");
        addIn(run.counts, "landed", r.stage);
      } else if (r.matched || r.joinedBoard) add(run.counts, "peopleMatched");
      else add(run.counts, "peopleUpdated");
      add(run.counts, "notes", await saveNotes(tx, r.personId, notes, team));
      const saved = await saveMessages(tx, r.personId, [...emails, ...others], team);
      for (const { m } of saved) add(run.counts, m.channel === "email" ? "emails" : m.channel === "call" ? "calls" : "texts");
      if (since) await repliesSeen(tx, r.personId, saved);
      if (since) await stopsSeen(tx, r.personId, saved);
      await queueMessageFiles(tx, r.personId, [...emails, ...others], ref.locationId);
      // A change check: someone in Spiral OS before this run, linked already or just matched by
      // email, whom the team reached by hand from HighLevel was contacted (the messages step then
      // finds these texts already saved, so it can't count them).
      const wasHere =
        existedBefore ||
        (Boolean(since) && !r.created && Boolean((await tx.query("select 1 from spiral.people where id = $1 and created_at <= $2", [r.personId, new Date(run.started_at).toISOString()]))[0]));
      if (wasHere) for (const { m } of saved) if (reachedThem(m)) await countImportedContact(tx, r.personId, m.at);
      await settleConversations(tx, [r.personId]);
    });
    } catch (e) {
      add(run.counts, "failed");
      console.error(`HighLevel import: contact ${row.contact_id} couldn't be saved:`, e);
    }
    run.cursor.last = row.contact_id;
    run.progress = { done: (run.progress.done ?? 0) + 1, total: run.progress.total };
  }
  return false;
}

/**
 * A reply seen in HighLevel (a change check, while both run side by side) still stops Spiral OS's
 * automations that stop on a reply. It never starts one: an import never does.
 */
async function repliesSeen(tx: Pick<Db, "query">, personId: string, saved: { m: ImportedMessage }[]) {
  for (const { m } of saved)
    if (m.direction === "in" && !m.isAutoReply && m.channel !== "call")
      await emit(tx, { type: "message.received", personId, data: { channel: m.channel, via: "highlevel" }, at: m.at, starts: false });
}

/**
 * A STOP texted to HighLevel's number while both run side by side (a change check) opts them out of
 * texts here too, as a STOP to Spiral OS's own number does: HighLevel's DND was often "active"
 * already, so comparing it on and off can't see a STOP sent after the team lifted the opt-out. Not
 * one they took back with a START after it, nor one older than a lift the team made (they asked).
 */
async function stopsSeen(tx: Pick<Db, "query">, personId: string, saved: { m: ImportedMessage }[]) {
  const words = saved
    .filter(({ m }) => m.direction === "in" && m.channel === "sms")
    .map(({ m }) => ({ m, intent: optOutIntent(null, m.bodyText ?? "") }))
    .filter((x) => x.intent)
    .sort((a, b) => a.m.at.getTime() - b.m.at.getTime());
  const last = words.at(-1);
  if (last?.intent !== "stop") return;
  // HighLevel's texts don't carry the number they came from: the lead's own (HighLevel's contact's).
  const [p] = await tx.query<{ phone: string | null }>("select phone from spiral.people where id = $1", [personId]);
  const address = toE164(p?.phone ?? null);
  if (!address) return;
  const [lifted] = await tx.query(
    "select 1 from spiral.lead_events where person_id = $1 and kind = 'opted_in' and data->>'channel' = 'sms' and at > $2::timestamptz limit 1",
    [personId, last.m.at.toISOString()],
  );
  if (lifted) return;
  await suppress(tx, { channel: "sms", address, reason: "stop", detail: "Texted STOP to HighLevel's number", personId });
}

/** What an email adds to the facts: the team writing by hand, or them writing in. */
function mergeEmailFacts(f: Facts, m: ImportedMessage): Facts {
  const add = factsFromMessage(m, false);
  return {
    ...(add.firstOut && (!f.firstOut || add.firstOut < f.firstOut) ? { firstOut: add.firstOut } : {}),
    ...(add.lastOut && (!f.lastOut || add.lastOut > f.lastOut) ? { lastOut: add.lastOut } : {}),
    ...(add.tried && (!f.tried || add.tried > f.tried) ? { tried: add.tried } : {}),
    ...(add.lastMail && (!f.lastMail || add.lastMail > f.lastMail) ? { lastMail: add.lastMail } : {}),
  };
}

/** Texts and calls from HighLevel's export, for everyone brought over. */
async function messages(ctx: Ctx): Promise<boolean> {
  const { run, db, hl } = ctx;
  const ref = refOf(ctx);
  const r = await hl.exportMessages({ cursor: run.cursor.next, limit: 500, startDate: run.cursor.since, sortBy: "createdAt", sortOrder: "asc" });
  const byContact = new Map<string, ImportedMessage[]>();
  for (const raw of r.messages) {
    const m = messageFrom(raw);
    if (!m) {
      addIn(run.counts, "skipped", skippedKind(raw.messageType));
      continue;
    }
    if (!raw.contactId) continue;
    byContact.set(raw.contactId, [...(byContact.get(raw.contactId) ?? []), m]);
  }
  if (byContact.size) {
    const links = await db.query<{ contact_id: string; person_id: string; existed: boolean }>(
      `select h.contact_id, h.person_id, (p.created_at < $2) as existed from spiral.highlevel_contacts h join spiral.people p on p.id = h.person_id
        where h.contact_id = any($1::text[])`,
      [[...byContact.keys()], new Date(run.started_at).toISOString()],
    );
    const team = await teamFor(db, ref);
    // Each contact's messages in their own transaction: one that can't be saved is noted and skipped.
    for (const l of links) {
      try {
        await db.transaction(async (tx) => {
        const msgs = byContact.get(l.contact_id)!;
        const saved = await saveMessages(tx, l.person_id, msgs, team);
        if (run.cursor.since) await repliesSeen(tx, l.person_id, saved);
        if (run.cursor.since) await stopsSeen(tx, l.person_id, saved);
        for (const { m } of saved) {
          add(run.counts, m.channel === "call" ? "calls" : "texts");
          if (l.existed && run.cursor.since && reachedThem(m)) await countImportedContact(tx, l.person_id, m.at);
        }
        await queueMessageFiles(tx, l.person_id, msgs, ref.locationId);
        await settleConversations(tx, [l.person_id]);
        });
      } catch (e) {
        add(run.counts, "failed");
        console.error(`HighLevel import: messages for contact ${l.contact_id} couldn't be saved:`, e);
      }
    }
  }
  run.progress = { done: (run.progress.done ?? 0) + r.messages.length, total: r.total };
  run.cursor.next = r.nextCursor;
  return !r.nextCursor || r.messages.length === 0;
}

/** Appointments and form answers, for everyone brought over. Steps: events, forms. */
async function records(ctx: Ctx): Promise<boolean> {
  const { run, db, hl, now } = ctx;
  const ref = refOf(ctx);
  const since = run.cursor.since;
  const step = run.cursor.step ?? "events";
  const personOf = async (ids: string[]) =>
    new Map(
      ids.length
        ? (await db.query<{ contact_id: string; person_id: string }>("select contact_id, person_id from spiral.highlevel_contacts where contact_id = any($1::text[]) and person_id is not null", [ids])).map(
            (r) => [r.contact_id, r.person_id],
          )
        : [],
    );

  if (step === "events") {
    const cals = Object.keys(ref.calendars);
    const windows = eventWindows(since, now);
    const cal = run.cursor.cal ?? 0;
    const win = run.cursor.win ?? 0;
    if (cal >= cals.length) {
      run.cursor.step = "forms";
      run.cursor.page = 1;
      return false;
    }
    const events: HlEvent[] = await hl.calendarEvents({ calendarId: cals[cal], ...windows[win] });
    const people = await personOf([...new Set(events.map((e) => e.contactId).filter((x): x is string => Boolean(x)))]);
    await db.transaction(async (tx) => {
      for (const e of events) {
        const personId = e.contactId ? people.get(e.contactId) : undefined;
        const startsAt = eventTime(e.startTime, ctx.timeZone);
        if (!personId || !startsAt) continue;
        const [before] = await tx.query<{ id: string; status: string; starts_at: Date | string; location: string | null }>(
          "select id, status, starts_at, location from spiral.appointments where source = 'highlevel' and external_id = $1",
          [e.id],
        );
        const status = e.deleted ? "canceled" : appointmentStatus(e.appointmentStatus);
        const location = e.address?.trim() || null;
        const saved = await saveAppointment(tx, {
          externalId: e.id,
          personId,
          calendar: ref.calendars[cals[cal]] ?? null,
          title: e.title?.trim() || null,
          startsAt,
          endsAt: eventTime(e.endTime, ctx.timeZone),
          status,
          location,
          notes: [e.notes, e.description].map((x) => x?.trim()).filter(Boolean).join("\n\n") || null,
        });
        if (saved) add(run.counts, "appointments");
        // A meeting moved or called off in HighLevel: runs Spiral OS started for it follow it (re-timed
        // or ended). Never a start (an import never starts an automation).
        if (saved && before) {
          const live = (x: string) => x !== "canceled" && x !== "no_show";
          if (live(before.status) && !live(status)) {
            await emit(tx, { type: "appointment.canceled", personId, data: { appointmentId: before.id }, starts: false });
          } else if (live(status) && (new Date(before.starts_at).getTime() !== startsAt.getTime() || (before.location ?? null) !== location)) {
            await emit(tx, {
              type: "appointment.changed",
              personId,
              data: { appointmentId: before.id, startsAt: startsAt.toISOString(), ...(location ? { place: location } : {}) },
              starts: false,
            });
          }
        }
      }
    });
    if (win + 1 < windows.length) run.cursor.win = win + 1;
    else {
      run.cursor.cal = cal + 1;
      run.cursor.win = 0;
    }
    run.progress = { done: cal * windows.length + win + 1, total: cals.length * windows.length };
    return false;
  }
  const page = run.cursor.page ?? 1;
  const r = await hl.formSubmissions({ page, limit: 100, startAt: since ? dayBefore(since) : BEGINNING });
  const people = await personOf([...new Set(r.submissions.map((s) => s.contactId).filter((x): x is string => Boolean(x)))]);
  await db.transaction(async (tx) => {
    for (const s of r.submissions) {
      const personId = s.contactId ? people.get(s.contactId) : undefined;
      if (personId && (await saveSubmission(tx, s, personId, ref))) add(run.counts, "submissions");
    }
  });
  run.progress = { done: (page - 1) * 100 + r.submissions.length, total: r.total };
  run.cursor.page = page + 1;
  return r.submissions.length < 100;
}

/** Copies queued files (form uploads, texted pictures) into Spiral OS's own storage. */
async function files(ctx: Ctx): Promise<boolean> {
  const { run, db, hl, storage } = ctx;
  // Due now: not copied, not given up on, and not waiting out a recent failure.
  const [{ n, due }] = await db.query<{ n: number; due: number }>(
    `select count(*)::int as n, (count(*) filter (where retry_at is null or retry_at <= now()))::int as due
       from spiral.highlevel_file_queue where copied_at is null and attempts < ${FILE_TRIES}`,
  );
  if (!storage || due === 0) {
    run.counts.filesWaiting = n;
    return true;
  }
  if (!run.progress.total) run.progress = { done: 0, total: due };
  const [q] = await db.query<{ url: string; person_id: string | null; target: { type: "submission" | "message"; id: string; label: string } }>(
    `select url, person_id, target from spiral.highlevel_file_queue
      where copied_at is null and attempts < ${FILE_TRIES} and (retry_at is null or retry_at <= now()) order by created_at, url limit 1`,
  );
  if (!q) return true;
  try {
    const f = await hl.file(q.url);
    const id = randomUUID();
    const key = fileKey(id);
    await storage.put(key, f.bytes, f.contentType);
    const sha256 = createHash("sha256").update(f.bytes).digest("hex");
    const kept = await db.transaction(async (tx) => {
      const name = await fileName(tx, q, f.filename, f.contentType);
      const [ins] = await tx.query<{ id: string; storage_path: string }>(
        `insert into spiral.files (id, person_id, storage_path, filename, content_type, size_bytes, sha256, source, source_ref, label)
         values ($1, $2, $3, $4, $5, $6, $7, 'highlevel', $8, $9)
         on conflict (source, source_ref) where source_ref is not null do nothing returning id, storage_path`,
        [id, q.person_id, key, name, f.contentType, f.bytes.byteLength, sha256, q.url, q.target.label],
      );
      // Copied before (a slice cut short after the copy): point at that copy instead.
      const file = ins ?? (await tx.query<{ id: string; storage_path: string }>("select id, storage_path from spiral.files where source = 'highlevel' and source_ref = $1", [q.url]))[0];
      // Every message and form answer that carries this address (a flyer texted to many leads).
      const copied = { id: file.id, storage_path: file.storage_path, filename: name, content_type: f.contentType, size_bytes: f.bytes.byteLength };
      const targets = await tx.query<{ type: string; id: string }>("select target_type as type, target_id as id from spiral.highlevel_file_targets where url = $1", [q.url]);
      if (!targets.some((t) => t.type === q.target.type && t.id === q.target.id)) targets.push(q.target);
      for (const t of targets) await attachCopied(tx, q.url, copied, t);
      await tx.query("update spiral.highlevel_file_queue set copied_at = now(), file_id = $2, error = null where url = $1", [q.url, file.id]);
      return Boolean(ins);
    });
    if (!kept) await storage.remove(key);
    add(run.counts, "files");
  } catch (e) {
    if (e instanceof HighLevelAuthError || e instanceof HighLevelBudgetError) throw e;
    // An address Spiral OS won't read from never will be: given up on at once, for good (REFUSED).
    // Anything else waits 10 minutes, then an hour, before its next try (a storage or network blip).
    const [row] = await db.query<{ attempts: number }>(
      `update spiral.highlevel_file_queue
          set attempts = case when $3 then ${FILE_REFUSED} else attempts + 1 end, error = $2,
              retry_at = now() + case attempts when 0 then interval '10 minutes' else interval '1 hour' end
        where url = $1 returning attempts`,
      [q.url, (e as Error).message.slice(0, 300), e instanceof HighLevelRefused],
    );
    if ((row?.attempts ?? FILE_TRIES) >= FILE_TRIES) add(run.counts, "filesFailed");
  }
  run.progress = { done: (run.progress.done ?? 0) + 1, total: run.progress.total };
  return false;
}

const EXTENSIONS: Record<string, string> = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/x-m4a": "m4a" };
const extensionFor = (contentType: string) => EXTENSIONS[contentType] ?? "mp3";

async function fileName(tx: Pick<Db, "query">, q: { target: { type: string; id: string; label: string }; url: string }, header: string | null, contentType: string): Promise<string> {
  if (q.target.type === "submission") {
    const [row] = await tx.query<{ name: string | null }>(
      "select a->'file'->>'name' as name from spiral.highlevel_submissions, jsonb_array_elements(answers) as a where id = $1 and a->'file'->>'url' = $2 limit 1",
      [q.target.id, q.url],
    );
    if (row?.name) return row.name;
  }
  // The address's last part, decoded when it can be (a bare "%" can't, and is kept as it is).
  const lastPart = new URL(q.url).pathname.split("/").pop() ?? "";
  let fromUrl = lastPart;
  try {
    fromUrl = decodeURIComponent(lastPart);
  } catch {
    // keep it as it was sent
  }
  // HighLevel names every recording "audio.mp3", whatever it is: name it by what it really is.
  if (q.target.label === "Call recording") return `Call recording.${extensionFor(contentType)}`;
  return (header || (/\.[a-z0-9]{2,5}$/i.test(fromUrl) ? fromUrl : "") || "file").slice(0, 200);
}

/** The run's last word: the marker the next change check starts from. */
async function finish(ctx: Ctx): Promise<boolean> {
  const { run, db } = ctx;
  // From when the facts were read: a reused check's start, else this run's own.
  if (run.kind !== "preview") await writeMarker(db, CHANGES_MARKER, run.cursor.basis ?? new Date(run.started_at).toISOString());
  return true;
}

