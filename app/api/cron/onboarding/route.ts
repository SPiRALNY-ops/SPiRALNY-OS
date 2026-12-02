import { onboardingTick } from "@/lib/onboarding/server";
import { cronAuthError } from "@/lib/sync/cron-auth";

/** Approved agents' set-up (the in-process scheduler calls it every minute). */
export async function POST(request: Request) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  try {
    return Response.json(await onboardingTick());
  } catch (error) {
    console.error("[onboarding] tick failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "The onboarding tick failed; it runs again shortly." }, { status: 500 });
  }
}
