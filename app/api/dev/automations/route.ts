import { getDb } from "@/lib/db";
import { automationsTick } from "@/lib/automations/server";

/**
 * Local development only (404 anywhere else): run the automations tick now instead of waiting for
 * the scheduler, or skip a lead's current wait so its next step runs straight away.
 *   POST {"kind":"tick"}
 *   POST {"kind":"skip-wait","personId":"…"}   (its waiting runs become due now, then a tick)
 */
export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") return new Response("Not found", { status: 404 });
  const input = (await request.json().catch(() => ({}))) as Record<string, string>;
  if (input.kind === "tick") return Response.json(await automationsTick());
  if (input.kind === "skip-wait") {
    if (!input.personId) return Response.json({ error: "personId is needed." }, { status: 400 });
    const db = await getDb();
    // The step after the wait is due now (not late), so a "send within N minutes" step still sends.
    const moved = await db.query<{ id: string }>(
      "update spiral.automation_runs set next_run_at = now(), due_at = now(), locked_until = null where person_id = $1 and status = 'active' returning id",
      [input.personId],
    );
    return Response.json({ moved: moved.length, tick: await automationsTick() });
  }
  return Response.json({ error: "kind must be tick or skip-wait." }, { status: 400 });
}
