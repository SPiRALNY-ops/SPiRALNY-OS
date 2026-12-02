import { calendarTick } from "@/lib/calendar/server";
import { cronAuthError } from "@/lib/sync/cron-auth";

/** Marcel's calendar: new, moved and canceled meetings with leads (the scheduler calls it every minute). */
export async function POST(request: Request) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  try {
    return Response.json(await calendarTick());
  } catch (error) {
    console.error("[calendar] read failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "Reading the calendar failed; it's tried again in a minute." }, { status: 500 });
  }
}
