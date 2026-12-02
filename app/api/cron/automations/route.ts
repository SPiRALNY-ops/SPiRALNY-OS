import { automationsTick } from "@/lib/automations/server";
import { cronAuthError } from "@/lib/sync/cron-auth";

/**
 * The automations tick (the in-process scheduler calls it every 30 seconds): reads new events
 * (starting and stopping runs), then carries due runs forward. Sends go through the outbox.
 */
export async function POST(request: Request) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  try {
    return Response.json(await automationsTick());
  } catch (error) {
    console.error("[automations] tick failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "The automations tick failed; it runs again shortly." }, { status: 500 });
  }
}
