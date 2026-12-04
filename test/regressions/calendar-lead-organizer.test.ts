/**
 * Regression (a bug fixed in review): applyEvent skips every attendee marked `organizer`. ourMeeting() deliberately accepts a meeting
 * someone else made once Marcel has accepted it, but when that someone is the lead (they sent Marcel
 * the invite and he accepted), the lead is the organizer and is skipped: no appointment on their
 * record, no reminders, and a "booked" exit never fires.
 */
import { expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { CalendarEvent } from "@/lib/sources/google-calendar";
import { applyEvent, ourMeeting } from "@/lib/calendar/sync";

it("a meeting a lead invited Marcel to, which he accepted, is an appointment on the lead", async () => {
  const db = await openPglite();
  await runMigrations(db, { local: true });
  const [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin) values ('jane@example.com', 'Jane Roe', 'website') returning id");
  const start = new Date(Date.now() + 48 * 3600_000).toISOString();
  const e: CalendarEvent = {
    id: "m1",
    status: "confirmed",
    summary: "Talk about joining",
    start: { dateTime: start },
    end: { dateTime: new Date(Date.parse(start) + 30 * 60_000).toISOString() },
    organizer: { email: "jane@example.com" },
    attendees: [
      { email: "jane@example.com", organizer: true, responseStatus: "accepted" },
      { email: "bellucci@spiralny.com", self: true, responseStatus: "accepted" },
    ],
    hangoutLink: "https://meet.google.com/abc-defg-hij",
  };
  expect(ourMeeting(e)).toBe(true);
  await db.transaction((tx) => applyEvent(tx, e, true, new Date()));
  expect(await db.query("select person_id, status from spiral.appointments")).toEqual([{ person_id: jane, status: "confirmed" }]);
  await db.close();
});
