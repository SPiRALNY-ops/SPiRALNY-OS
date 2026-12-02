"use server";

/** Stopping one automation for one lead, from their record (anyone on the team). */
import { z } from "zod";
import { stopRunByHand } from "@/lib/automations/engine";
import { run } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";
import { getDb } from "@/lib/db";

const Input = z.object({ runId: z.uuid() });

export async function stopAutomationRun(input: unknown): Promise<ActionResult> {
  return run(Input, input, async (db, actorId, data) => {
    const [me] = await (await getDb()).query<{ name: string | null }>("select coalesce(full_name, email) as name from spiral.profiles where user_id = $1", [actorId]);
    const stopped = await stopRunByHand(db, data.runId, me?.name ?? "someone on the team");
    return stopped ? { ok: true as const } : { ok: false as const, error: "It already finished or was stopped." };
  });
}
