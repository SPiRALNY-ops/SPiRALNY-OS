import { messagesTick } from "@/lib/messaging/server";
import { cronAuthError } from "@/lib/sync/cron-auth";

/**
 * The sending tick (the in-process scheduler calls it every 20 seconds): send what's due, settle
 * messages whose fate isn't known yet, and read new email in info@ (at most once a minute).
 */
export async function POST(request: Request) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  try {
    return Response.json(await messagesTick());
  } catch (error) {
    console.error("[messages] tick failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "The sending tick failed; it runs again shortly." }, { status: 500 });
  }
}
