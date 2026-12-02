/**
 * What Settings shows about the HighLevel import: whether access is set up, the run going on now,
 * the last preview, import and change check, and how many people came across.
 */
import type { Db } from "@/lib/db/types";
import { currentRun } from "./run";
import type { Counts, Phase, RunKind, RunRow, RunStatus } from "./types";

export type RunView = {
  id: number;
  kind: RunKind;
  status: RunStatus;
  phase: Phase | null;
  /** Which part of the phase (forms, opps, events, texts, mail). */
  detail: string | null;
  /** 1-based position of the phase in this run, and how many phases it has. */
  step: number;
  steps: number;
  progress: { done: number; total: number } | null;
  counts: Counts;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  resumeAfter: string | null;
  /** Running, but no progress saved for minutes: the worker stopped (a restart in the middle). */
  stalled: boolean;
  /** Paused, and its wait is over: it can carry on now. */
  resumeDue: boolean;
};

const STALLED_MS = 3 * 60_000;

export type HighLevelStatus = {
  configured: boolean;
  storageReady: boolean;
  current: RunView | null;
  lastPreview: RunView | null;
  lastImport: RunView | null;
  lastChanges: RunView | null;
  /** The most recent run, if it ended in an error (so Settings can say so). */
  failed: RunView | null;
  /** Totals over every change check since the import. */
  changesTotals: Counts;
  changeChecks: number;
  imported: { people: number; archive: number; since: string | null };
  /** Files HighLevel holds, as they stand now: copied, still to copy, or given up on. */
  files: { copied: number; waiting: number; failed: number };
  /** What's in Spiral OS from HighLevel now, counted from the records themselves. */
  brought: { people: number; matched: number; emails: number; texts: number; calls: number; notes: number; appointments: number; submissions: number };
  /** When people first came across, and when everything was last read. */
  firstImportAt: string | null;
};

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);

export function viewOf(r: RunRow): RunView {
  const plan = r.cursor.plan ?? [];
  const i = r.phase ? plan.indexOf(r.phase) : -1;
  const total = Number(r.progress.total ?? 0);
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    phase: r.phase,
    detail: r.cursor.step ?? null,
    step: i >= 0 ? i + 1 : plan.length,
    steps: plan.length,
    progress: total > 0 ? { done: Math.min(Number(r.progress.done ?? 0), total), total } : null,
    counts: r.counts,
    error: r.error,
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at),
    resumeAfter: r.cursor.resumeAfter ?? null,
    stalled: r.status === "running" && Date.now() - Date.parse(iso(r.heartbeat_at) ?? iso(r.started_at)!) > STALLED_MS,
    resumeDue: r.status === "paused" && (!r.cursor.resumeAfter || Date.parse(r.cursor.resumeAfter) <= Date.now()),
  };
}

async function last(db: Pick<Db, "query">, kind: RunKind, status: RunStatus = "done"): Promise<RunView | null> {
  const [r] = await db.query<Record<string, unknown>>("select * from spiral.highlevel_runs where kind = $1 and status = $2 order by started_at desc limit 1", [kind, status]);
  return r ? viewOf({ ...(r as unknown as RunRow), id: Number(r.id), cursor: (r.cursor ?? {}) as RunRow["cursor"], progress: (r.progress ?? {}) as RunRow["progress"], counts: (r.counts ?? {}) as Counts }) : null;
}

export async function highLevelStatus(db: Pick<Db, "query">, opts: { configured: boolean; storageReady: boolean }): Promise<HighLevelStatus> {
  const [current, lastPreview, lastImport, lastChanges, latest, totals] = await Promise.all([
    currentRun(db),
    last(db, "preview"),
    last(db, "import"),
    last(db, "changes"),
    db.query<Record<string, unknown>>("select * from spiral.highlevel_runs order by started_at desc limit 1"),
    db.query<{ people: number; archive: number; since: string | null; copied: number; waiting: number; failed: number }>(
      `select (select count(*)::int from spiral.highlevel_contacts where person_id is not null) as people,
              (select count(*)::int from spiral.highlevel_contacts) as archive,
              (select value from spiral.sync_state where key = 'highlevel_changes_since') as since,
              (select count(*)::int from spiral.highlevel_file_queue where copied_at is not null) as copied,
              (select count(*)::int from spiral.highlevel_file_queue where copied_at is null and attempts < 3) as waiting,
              (select count(*)::int from spiral.highlevel_file_queue where copied_at is null and attempts >= 3) as failed`,
    ),
  ]);
  const [b] = await db.query<HighLevelStatus["brought"] & { first: Date | null }>(
    `select (select count(*)::int from spiral.highlevel_contacts where person_id is not null) as people,
            (select count(distinct person_id)::int from spiral.lead_events where kind = 'imported' and data->>'matched' = 'true') as matched,
            (select count(*)::int from spiral.messages where provider = 'highlevel' and channel = 'email') as emails,
            (select count(*)::int from spiral.messages where provider = 'highlevel' and channel = 'sms') as texts,
            (select count(*)::int from spiral.messages where provider = 'highlevel' and channel = 'call') as calls,
            (select count(*)::int from spiral.lead_notes where source = 'highlevel' and deleted_at is null) as notes,
            (select count(*)::int from spiral.appointments where source = 'highlevel') as appointments,
            (select count(*)::int from spiral.highlevel_submissions where person_id is not null) as submissions,
            (select min(finished_at) from spiral.highlevel_runs where kind = 'import' and status = 'done') as first`,
  );
  const latestRow = latest[0];
  const failed =
    latestRow && latestRow.status === "error"
      ? viewOf({ ...(latestRow as unknown as RunRow), id: Number(latestRow.id), cursor: (latestRow.cursor ?? {}) as RunRow["cursor"], progress: {}, counts: (latestRow.counts ?? {}) as Counts })
      : null;
  // What the change checks since the import brought in, added up.
  const changes = lastImport
    ? await db.query<{ counts: Counts }>("select counts from spiral.highlevel_runs where kind = 'changes' and status = 'done' and started_at > $1", [lastImport.startedAt])
    : [];
  const changesTotals: Counts = {};
  for (const { counts } of changes)
    for (const k of ["peopleNew", "emails", "texts", "calls", "notes", "appointments", "submissions", "optOutsAdded"] as const)
      if (counts[k]) (changesTotals as Record<string, number>)[k] = ((changesTotals as Record<string, number>)[k] ?? 0) + (counts[k] as number);
  return {
    configured: opts.configured,
    storageReady: opts.storageReady,
    current: current ? viewOf(current) : null,
    lastPreview,
    lastImport,
    lastChanges,
    failed,
    changesTotals,
    changeChecks: changes.length,
    imported: { people: totals[0]?.people ?? 0, archive: totals[0]?.archive ?? 0, since: totals[0]?.since ?? null },
    files: { copied: totals[0]?.copied ?? 0, waiting: totals[0]?.waiting ?? 0, failed: totals[0]?.failed ?? 0 },
    brought: { people: b.people, matched: b.matched, emails: b.emails, texts: b.texts, calls: b.calls, notes: b.notes, appointments: b.appointments, submissions: b.submissions },
    firstImportAt: iso(b.first),
  };
}
