"use server";

/**
 * Moving off HighLevel, from Settings: preview who would come across, bring them over, check for
 * changes now, stop a run, or carry a stalled one on. Marcel's and OpsLabs' only; every action
 * checks the user and its input. Spiral OS only ever reads from HighLevel.
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";
import { stopRun } from "@/lib/highlevel/run";
import { kickWorker, startHighLevel } from "@/lib/highlevel/server";

const NOT_YOURS = { ok: false as const, error: "Only Marcel or OpsLabs can do this." };

async function manager() {
  const user = await requireUser();
  return user.role === "owner" || user.role === "opslabs" ? user : null;
}

const Start = z.object({ kind: z.enum(["preview", "import", "changes"]), full: z.boolean().optional() });

export async function startHighLevelRun(input: unknown): Promise<ActionResult> {
  const user = await manager();
  if (!user) return NOT_YOURS;
  const p = parse(Start, input);
  if (!p.ok) return p;
  const r = await startHighLevel(p.data.kind, user.id, { full: p.data.full });
  refresh();
  return r.ok ? { ok: true } : r;
}

export async function stopHighLevelRun(): Promise<ActionResult> {
  if (!(await manager())) return NOT_YOURS;
  await stopRun(await getDb());
  refresh();
  return { ok: true };
}

/** Carries on a run whose worker stopped (a restart, a paused run whose wait is over). */
export async function resumeHighLevelRun(): Promise<ActionResult> {
  if (!(await manager())) return NOT_YOURS;
  kickWorker();
  refresh();
  return { ok: true };
}
