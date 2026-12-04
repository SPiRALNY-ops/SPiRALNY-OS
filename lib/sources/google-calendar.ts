/**
 * Marcel's Google Calendar, read-only (Calendar API v3, plain fetch), as him through domain-wide
 * delegation with the narrowest read scope for events. From the Calendar API reference and the
 * "Synchronize resources efficiently" guide (developers.google.com/workspace/calendar/api):
 *  - GET calendar/v3/calendars/{calendarId}/events  singleEvents, maxResults (≤ 2500), pageToken,
 *    and either timeMin (the first, full read) or syncToken (every read after). syncToken can't be
 *    combined with timeMin, timeMax, updatedMin, q, orderBy, iCalUID or the extended-property
 *    filters; the other parameters must match the full read's. nextSyncToken comes on the last page.
 *  - A 410 (reason fullSyncRequired) means the token expired: read everything again.
 *  - Incremental reads always include deleted events, as status "cancelled" (only id is certain).
 */
import { HttpError, requestJson, type Fetch } from "./http";
import type { TokenSource } from "./google-service-account";

export const CALENDAR_SCOPES = ["https://www.googleapis.com/auth/calendar.events.readonly"];

export type CalendarAttendee = { email?: string; displayName?: string; responseStatus?: "needsAction" | "declined" | "tentative" | "accepted"; self?: boolean; organizer?: boolean; resource?: boolean };
export type CalendarEvent = {
  id: string;
  status?: "confirmed" | "tentative" | "cancelled";
  summary?: string;
  location?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: CalendarAttendee[];
  /** Who made it (Events resource "organizer"; self = the calendar being read). */
  organizer?: { email?: string; self?: boolean };
  /** When the meeting was made (Events resource "created", RFC 3339). */
  created?: string;
  eventType?: string;
};
export type EventsPage = { items?: CalendarEvent[]; nextPageToken?: string; nextSyncToken?: string };

export function googleCalendar(fetchFn: Fetch, tokens: TokenSource) {
  return {
    /** One page of events, or "gone" when the sync token has expired (HTTP 410). */
    async events(calendarId: string, q: { syncToken?: string; timeMin?: Date; pageToken?: string }): Promise<EventsPage | "gone"> {
      const params = new URLSearchParams({ singleEvents: "true", maxResults: "2500" });
      if (q.syncToken) params.set("syncToken", q.syncToken);
      else if (q.timeMin) params.set("timeMin", q.timeMin.toISOString());
      if (q.pageToken) params.set("pageToken", q.pageToken);
      try {
        return await requestJson<EventsPage>(fetchFn, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params}`, {
          service: "Google Calendar",
          headers: { authorization: `Bearer ${await tokens.token()}` },
        });
      } catch (error) {
        if (error instanceof HttpError && error.status === 410) return "gone";
        throw error;
      }
    },
  };
}

export type GoogleCalendar = ReturnType<typeof googleCalendar>;
