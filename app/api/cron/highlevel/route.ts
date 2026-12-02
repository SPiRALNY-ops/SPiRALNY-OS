import { highLevelTick } from "@/lib/highlevel/server";
import { cronAuthError } from "@/lib/sync/cron-auth";

/**
 * The HighLevel import's tick (the in-process scheduler calls it every minute): carries a running
 * import forward, and checks HighLevel for changes every 10 minutes once people are brought over.
 * Reads HighLevel only.
 */
export async function POST(request: Request) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  try {
    return Response.json(await highLevelTick());
  } catch (error) {
    console.error("[highlevel] tick failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "The HighLevel tick failed; it runs again shortly." }, { status: 500 });
  }
}
