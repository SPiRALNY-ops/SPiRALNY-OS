/** Marcel's calendar on this server: read every minute when its service account and owner are set. */
import "server-only";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { CALENDAR_SCOPES, googleCalendar } from "@/lib/sources/google-calendar";
import { parseServiceAccountKey, serviceAccountTokens } from "@/lib/sources/google-service-account";
import { syncCalendar, type CalendarResult } from "./sync";

const holder = globalThis as unknown as { __spiralCalendar?: { id: string; calendar: ReturnType<typeof googleCalendar> } };

export const calendarConfigured = () => Boolean(parseServiceAccountKey(env().CALENDAR_SERVICE_ACCOUNT_KEY) && env().CALENDAR_OWNER);

export async function calendarTick(): Promise<CalendarResult | { status: "off" }> {
  const e = env();
  const key = parseServiceAccountKey(e.CALENDAR_SERVICE_ACCOUNT_KEY);
  const owner = e.CALENDAR_OWNER?.trim().toLowerCase();
  if (!key || !owner) return { status: "off" };
  const id = `${key.client_email}|${owner}`;
  if (holder.__spiralCalendar?.id !== id) {
    holder.__spiralCalendar = { id, calendar: googleCalendar(fetch, serviceAccountTokens({ fetch, key, scopes: CALENDAR_SCOPES, subject: owner })) };
  }
  // The owner's primary calendar, read as them.
  return syncCalendar({ db: await getDb(), calendar: holder.__spiralCalendar.calendar, calendarId: "primary" });
}
