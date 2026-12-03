/**
 * The daily sync: runs each connected source in order and logs every run.
 * A source whose access isn't set up yet is reported as "not-ready" and
 * leaves no log row, so the Analytics tab keeps its sample data.
 */
import { parseKey } from "@/lib/crypto";
import type { Db } from "@/lib/db/types";
import { getGoogleConnection, googleAccessToken, type GoogleConnection } from "@/lib/sources/google-account";
import { GOOGLE_SCOPES } from "@/lib/sources/google-oauth";
import type { Fetch } from "@/lib/sources/http";
import { syncForms } from "./forms";
import { syncGa4 } from "./ga4";
import { syncGsc } from "./gsc";
import { syncInstantly } from "./instantly";
import { syncLeadSheet } from "./lead-sheet";
import { acquireLease, releaseLease, renewLease, writeMarker } from "./lease";
import { closeStaleRuns, recordRun } from "./store";
import { SYNC_ORDER, type RunSummary, type SourceResult, type SyncConfig, type SyncContext, type SyncSource } from "./types";

export type Readiness = { ready: true } | { ready: false; reason: string };

/** What each source still needs before it can sync. */
export function sourceReadiness(config: SyncConfig, google: GoogleConnection | null): Record<SyncSource, Readiness> {
  const googleReady = (scope: string, label: string): Readiness => {
    if (!config.google) return { ready: false, reason: "Google OAuth client isn't configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)." };
    if (!config.encryptionKey) return { ready: false, reason: "APP_ENCRYPTION_KEY isn't set." };
    if (!google) return { ready: false, reason: "Google isn't connected yet." };
    if (!google.scopes.includes(scope)) return { ready: false, reason: `Reconnect Google and allow ${label}.` };
    return { ready: true };
  };
  const ga4 = googleReady(GOOGLE_SCOPES.ga4, "Google Analytics");
  return {
    forms: googleReady(GOOGLE_SCOPES.gmail, "Gmail"),
    lead_sheet: (() => {
      const r = googleReady(GOOGLE_SCOPES.sheets, "Google Sheets");
      return r.ready && !config.leadSheetId ? { ready: false as const, reason: "LEAD_SHEET_ID isn't set." } : r;
    })(),
    instantly: config.instantlyApiKey ? { ready: true } : { ready: false, reason: "INSTANTLY_API_KEY isn't set." },
    gsc: googleReady(GOOGLE_SCOPES.gsc, "Search Console"),
    ga4: ga4.ready && !config.ga4PropertyId ? { ready: false, reason: "GA4_PROPERTY_ID isn't set." } : ga4,
  };
}

const STEPS: Record<SyncSource, (ctx: SyncContext) => Promise<SourceResult>> = {
  forms: syncForms,
  lead_sheet: syncLeadSheet,
  instantly: syncInstantly,
  gsc: syncGsc,
  ga4: syncGa4,
};

export async function runSync(
  deps: { db: Db; fetch: Fetch; today: string; config: SyncConfig },
  only?: SyncSource[],
): Promise<RunSummary[]> {
  const { db } = deps;
  // Only one sync at a time, even across two servers (during a deploy both run for a while).
  const lease = await acquireLease(db);
  if (!lease) return [];
  try {
    return await runSteps(deps, only, lease);
  } finally {
    await releaseLease(db, lease);
  }
}

async function runSteps(
  deps: { db: Db; fetch: Fetch; today: string; config: SyncConfig },
  only: SyncSource[] | undefined,
  lease: { holder: string },
): Promise<RunSummary[]> {
  const { db, config } = deps;
  // Holding the lease, any run still marked "running" belongs to a sync that died mid-way.
  await closeStaleRuns(db);
  const google = await getGoogleConnection(db);
  const readiness = sourceReadiness(config, google);

  const ctx: SyncContext = { ...deps, heartbeat: async () => void (await renewLease(db, lease)) };
  if (config.google && config.encryptionKey && google) {
    const key = parseKey(config.encryptionKey);
    ctx.googleToken = () => googleAccessToken(db, deps.fetch, config.google!, key);
  }

  const results: RunSummary[] = [];
  for (const source of SYNC_ORDER) {
    if (only && !only.includes(source)) continue;
    const r = readiness[source];
    if (!r.ready) {
      results.push({ source, status: "not-ready", rows: 0, message: r.reason });
      continue;
    }
    results.push(await recordRun(db, source, () => STEPS[source](ctx)));
    await ctx.heartbeat!();
  }
  return results;
}

export type FormsCheck =
  | { status: "stored"; rows: number }
  | { status: "nothing-new" }
  | { status: "busy" }
  | { status: "not-ready"; reason: string };

/**
 * The quick check behind "every new lead appears within a minute": reads new form emails only.
 * It shares the sync lease (never runs beside a sync), and logs a run in spiral.sync_runs only
 * when it stored something, so an empty check doesn't change the Analytics data version (and
 * doesn't throw away the Analytics cache). The time of the last check is kept as a marker.
 */
export async function checkForms(deps: { db: Db; fetch: Fetch; today: string; config: SyncConfig }): Promise<FormsCheck> {
  const { db, config } = deps;
  const readiness = sourceReadiness(config, await getGoogleConnection(db)).forms;
  if (!readiness.ready) return { status: "not-ready", reason: readiness.reason };
  const lease = await acquireLease(db);
  if (!lease) return { status: "busy" };
  try {
    const key = parseKey(config.encryptionKey!);
    const ctx: SyncContext = {
      ...deps,
      googleToken: () => googleAccessToken(db, deps.fetch, config.google!, key),
      heartbeat: async () => void (await renewLease(db, lease)),
    };
    const startedAt = new Date().toISOString();
    const result = await syncForms(ctx);
    await writeMarker(db, "forms_checked_at", new Date().toISOString());
    if (result.status !== "success" || result.rows === 0) return { status: "nothing-new" };
    await db.query(
      `insert into spiral.sync_runs (source, status, started_at, finished_at, rows_written, range_start, range_end, message)
       values ('forms', 'success', $1::timestamptz, now(), $2, $3::date, $4::date, $5)`,
      [startedAt, result.rows, result.rangeStart ?? null, result.rangeEnd ?? null, result.message ?? null],
    );
    return { status: "stored", rows: result.rows };
  } finally {
    await releaseLease(db, lease);
  }
}

export type { RunSummary, SyncConfig, SyncSource } from "./types";
