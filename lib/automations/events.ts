/**
 * The automation event outbox. Every change that could start or stop an automation is written
 * here in the same transaction as the change itself, so an event exists exactly when the change
 * does (nothing is lost if the server stops right after, nothing is recorded for a change that
 * rolled back). The runner (lib/automations/engine.ts) reads them in order.
 *
 * `starts: false` marks what an import or a sync did: such events still stop runs (a reply seen in
 * HighLevel is still a reply), but never start one. An event caused by an automation's own step
 * carries that run's id and one more level of depth, so an automation can't start itself and
 * chains stop at MAX_DEPTH.
 */
import type { Db } from "@/lib/db/types";
import { tagKey } from "@/lib/tag-key";
import type { EventType } from "./definition";

type Tx = Pick<Db, "query">;

/** Automations started by automations stop this many levels down. */
export const MAX_DEPTH = 3;

export type EmitInput = {
  type: EventType;
  personId: string;
  data?: Record<string, unknown>;
  /** When it happened (a form's own time); now by default. */
  at?: Date;
  /** False for anything an import or a sync did: it may stop runs but never starts one. */
  starts?: boolean;
  actorId?: string | null;
  /** The run whose step caused it, and that run's depth. */
  cause?: { runId: string; depth: number } | null;
};

export async function emit(tx: Tx, e: EmitInput): Promise<void> {
  await tx.query(
    `insert into spiral.automation_events (type, person_id, data, at, starts, actor_id, cause_run_id, depth)
     values ($1, $2, $3::jsonb, coalesce($4::timestamptz, now()), $5, $6, $7, $8)`,
    [
      e.type,
      e.personId,
      JSON.stringify(e.data ?? {}),
      e.at?.toISOString() ?? null,
      e.starts ?? true,
      e.actorId ?? null,
      e.cause?.runId ?? null,
      e.cause ? e.cause.depth + 1 : 0,
    ],
  );
}

export type EventRow = {
  id: number;
  type: EventType;
  person_id: string;
  data: Record<string, unknown>;
  at: Date | string;
  starts: boolean;
  actor_id: string | null;
  cause_run_id: string | null;
  depth: number;
};

/** Whether an event's data matches a trigger's `match` (each key equal to the value, or one of a list; case-insensitive). */
export function matches(data: Record<string, unknown>, match: Record<string, string | string[]> | undefined): boolean {
  if (!match) return true;
  return Object.entries(match).every(([k, want]) => {
    const got = data[k];
    if (got === undefined || got === null) return false;
    // A tag matches however it's spelled ("…asociation" or "…association"), like the rest in any case.
    const norm = k === "tag" ? tagKey : (x: string) => x.trim().toLowerCase();
    const g = norm(String(got));
    return (Array.isArray(want) ? want : [want]).some((w) => norm(w) === g);
  });
}
