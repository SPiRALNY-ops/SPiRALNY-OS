/**
 * The HighLevel import on this server: its configuration from the environment, the background
 * worker that carries a run to the end in slices, and the change check every 10 minutes.
 */
import "server-only";
import { after } from "next/server";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { highLevel, type HighLevelConfig } from "@/lib/sources/highlevel";
import { storageFromEnv } from "@/lib/storage";
import { currentRun, runSlice, startRun, type ImportDeps, type StartResult } from "./run";
import type { RunKind } from "./types";

/** How often HighLevel is checked for changes once people have been brought over. */
export const CHANGES_EVERY_MINUTES = 10;
const SLICE_MS = 25_000;

export function highLevelConfig(): HighLevelConfig | null {
  const e = env();
  return e.GHL_PRIVATE_TOKEN && e.GHL_LOCATION_ID ? { token: e.GHL_PRIVATE_TOKEN, locationId: e.GHL_LOCATION_ID } : null;
}

export async function importDeps(): Promise<ImportDeps | null> {
  const cfg = highLevelConfig();
  if (!cfg) return null;
  return { db: await getDb(), hl: highLevel(fetch, cfg), storage: storageFromEnv(), timeZone: env().TIMEZONE };
}

// One worker per server; the database lease keeps two servers from working on a run at once.
const holder = globalThis as unknown as { __spiralHighLevel?: Promise<void> };

/** Carries the current run forward, a slice at a time, until it finishes, pauses or fails. */
async function work(): Promise<void> {
  for (;;) {
    const deps = await importDeps();
    if (!deps) return;
    const r = await runSlice(deps, SLICE_MS);
    if (r.status !== "running") return;
  }
}

/** Keeps the worker going past the response. Call from a Server Action or Route Handler. */
export function kickWorker(): void {
  if (holder.__spiralHighLevel) return;
  const run = work()
    .catch((error) => console.error("[highlevel] worker stopped", error instanceof Error ? error.message : error))
    .finally(() => {
      holder.__spiralHighLevel = undefined;
    });
  holder.__spiralHighLevel = run;
  after(() => run);
}

export async function startHighLevel(kind: RunKind, userId: string | null, opts: { full?: boolean } = {}): Promise<StartResult> {
  if (!highLevelConfig()) return { ok: false, error: "HighLevel access isn't set up on this server (GHL_PRIVATE_TOKEN and GHL_LOCATION_ID)." };
  const r = await startRun(await getDb(), kind, userId, opts);
  if (r.ok) kickWorker();
  return r;
}

/**
 * The scheduler's minute tick: carries on a run (a paused one once its wait is over), and starts
 * a change check every 10 minutes once people have been brought over.
 */
export async function highLevelTick(): Promise<{ status: string }> {
  const deps = await importDeps();
  if (!deps) return { status: "not-configured" };
  const run = await currentRun(deps.db);
  if (!run) {
    const [due] = await deps.db.query<{ due: boolean }>(
      `select exists (select 1 from spiral.sync_state where key = 'highlevel_changes_since')
          and not exists (select 1 from spiral.highlevel_runs where started_at > now() - make_interval(mins => $1)) as due`,
      [CHANGES_EVERY_MINUTES],
    );
    if (!due?.due) return { status: "idle" };
    const started = await startRun(deps.db, "changes", null);
    if (!started.ok) return { status: "busy" };
  }
  const r = await runSlice(deps, 50_000);
  return { status: r.status };
}
