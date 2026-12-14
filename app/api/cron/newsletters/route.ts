import { newslettersTick } from "@/lib/newsletters/server";
import { cronAuthError } from "@/lib/sync/cron-auth";

/** The next few people each newsletter goes to (the in-process scheduler calls it every minute). */
export async function POST(request: Request) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  try {
    return Response.json(await newslettersTick());
  } catch (error) {
    console.error("[newsletters] tick failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "The newsletters tick failed; it runs again shortly." }, { status: 500 });
  }
}
