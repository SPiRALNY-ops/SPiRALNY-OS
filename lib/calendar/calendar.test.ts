/**
 * Marcel's calendar: the first read fills in and starts nothing; after that, meetings with known
 * leads become appointments and events (booked, moved, canceled, declined, someone taken off);
 * Spiral NY's own addresses, strangers and all-day entries are left alone; Google's "read it all
 * again" (410) reports only real changes; and the appointment automation follows along.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { processEvents, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { LIBRARY } from "@/lib/automations/library";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import type { CalendarEvent, EventsPage, GoogleCalendar } from "@/lib/sources/google-calendar";
import { ourMeeting, placeOf, syncCalendar } from "./sync";

function fakeCalendar() {
  let events: CalendarEvent[] = [];
  let changed: CalendarEvent[] = [];
  let version = 0;
  let expire = false;
  const calls: { syncToken?: string; timeMin?: string }[] = [];
  const api: GoogleCalendar = {
    async events(_id, q): Promise<EventsPage | "gone"> {
      calls.push({ syncToken: q.syncToken, timeMin: q.timeMin?.toISOString() });
      if (q.syncToken && expire) {
        expire = false;
        return "gone";
      }
      const items = q.syncToken ? changed : events.filter((e) => e.status !== "cancelled");
      changed = [];
      return { items, nextSyncToken: `t${++version}` };
    },
  };
  return {
    api,
    calls,
    /** Puts the meeting in the calendar (as an incremental read would report it). */
    set(e: CalendarEvent) {
      events = [...events.filter((x) => x.id !== e.id), e];
      changed.push(e);
    },
    remove(id: string) {
      events = events.filter((x) => x.id !== id);
      changed.push({ id, status: "cancelled" });
    },
    expireToken: () => (expire = true),
  };
}

const at = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
const meeting = (id: string, start: string, attendees: { email: string; responseStatus?: "accepted" | "declined" | "needsAction" }[], extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  status: "confirmed",
  summary: "SPiRALNY meeting",
  start: { dateTime: start },
  end: { dateTime: new Date(Date.parse(start) + 30 * 60_000).toISOString() },
  attendees: [{ email: "bellucci@spiralny.com", organizer: true, self: true }, ...attendees],
  ...extra,
});

describe("Marcel's calendar", () => {
  let db: Db;
  let jane: string;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin) values ('jane@example.com', 'Jane Roe', 'website') returning id");
  });
  const events = () => db.query<{ type: string; starts: boolean }>("select type, starts from spiral.automation_events order by id");
  const appts = () => db.query<{ status: string; starts_at: string; location: string | null }>("select status, starts_at, location from spiral.appointments order by created_at");

  it("the first read fills in and starts nothing; then each change is an event", async () => {
    const cal = fakeCalendar();
    cal.set(meeting("m1", at(48), [{ email: "Jane@Example.com", responseStatus: "needsAction" }], { hangoutLink: "https://meet.google.com/abc-defg-hij" }));
    cal.set(meeting("m2", at(50), [{ email: "stranger@example.com" }])); // not a lead: Marcel's own business
    cal.set(meeting("m3", at(52), [{ email: "manuel@spiralny.com" }])); // the team
    cal.set({ ...meeting("m4", at(0), [{ email: "jane@example.com" }]), start: { date: "2026-12-03" }, end: { date: "2026-12-04" } }); // all day
    const first = await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    expect(first).toMatchObject({ status: "ok", first: true, booked: 1 });
    expect(cal.calls[0].timeMin).toBeTruthy();
    expect(await events()).toEqual([{ type: "appointment.booked", starts: false }]);
    expect(await appts()).toEqual([{ status: "booked", starts_at: expect.anything(), location: "https://meet.google.com/abc-defg-hij" }]);

    // Moved: one "changed".
    cal.set(meeting("m1", at(72), [{ email: "jane@example.com", responseStatus: "accepted" }], { hangoutLink: "https://meet.google.com/abc-defg-hij" }));
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ first: false, changed: 1 });
    expect(cal.calls[1]).toEqual({ syncToken: "t1", timeMin: undefined });
    expect((await appts())[0].status).toBe("confirmed");
    // Declined: canceled.
    cal.set(meeting("m1", at(72), [{ email: "jane@example.com", responseStatus: "declined" }]));
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ canceled: 1 });
    // Booked again, then the meeting deleted.
    cal.set(meeting("m1", at(80), [{ email: "jane@example.com", responseStatus: "accepted" }]));
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ booked: 1 });
    cal.remove("m1");
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ canceled: 1 });
    expect((await events()).map((e) => `${e.type}${e.starts ? "" : " (fill-in)"}`)).toEqual([
      "appointment.booked (fill-in)",
      "appointment.changed",
      "appointment.canceled",
      "appointment.booked",
      "appointment.canceled",
    ]);
  });

  it("someone taken off a meeting is canceled for them; Google's full re-read reports only what changed", async () => {
    const [{ id: sam }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin) values ('sam@example.com', 'Sam Lee', 'website') returning id");
    const cal = fakeCalendar();
    await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    cal.set(meeting("g1", at(30), [{ email: "jane@example.com" }, { email: "sam@example.com" }]));
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ booked: 2 });
    cal.set(meeting("g1", at(30), [{ email: "jane@example.com" }]));
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ canceled: 1 });
    expect((await db.query<{ status: string }>("select status from spiral.appointments where person_id = $1", [sam]))[0].status).toBe("canceled");

    cal.expireToken();
    const before = (await events()).length;
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ status: "resynced", booked: 0, changed: 0, canceled: 0 });
    expect((await events()).length).toBe(before);
    expect(cal.calls.at(-1)!.timeMin).toBeTruthy();

    // Deleted while the token was stale: Google's full read simply doesn't list it any more.
    cal.set(meeting("g2", at(40), [{ email: "jane@example.com" }]));
    await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    cal.remove("g2");
    cal.expireToken();
    expect(await syncCalendar({ db, calendar: cal.api, calendarId: "primary" })).toMatchObject({ status: "resynced", canceled: 1 });
    expect(await db.query("select status from spiral.appointments where external_id like 'g2|%'")).toEqual([{ status: "canceled" }]);
    expect((await events()).at(-1)).toEqual({ type: "appointment.canceled", starts: true });
    void jane;
  });

  it("a booked meeting starts the appointment reminders; a meeting already over doesn't", async () => {
    await syncLibrary(db, LIBRARY);
    await setMode(db, "appointment_reminders", "test", null);
    const cal = fakeCalendar();
    await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    cal.set(meeting("r1", at(-2), [{ email: "jane@example.com" }]));
    cal.set(meeting("r2", at(26), [{ email: "jane@example.com" }]));
    await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    const deps: EngineDeps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false };
    expect((await processEvents(deps)).started).toBe(1);
    expect(placeOf({ id: "x", location: " 575 Fifth Ave ", hangoutLink: "https://meet.google.com/x" })).toBe("575 Fifth Ave");
  });

  it("an invite from outside, with a lead on it, is not Spiral NY's meeting", async () => {
    const cal = fakeCalendar();
    await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    const outsider = { email: "someone@evil.example", organizer: true };
    // Google adds it to Marcel's calendar on its own; he hasn't answered it.
    cal.set(meeting("x1", at(30), [{ email: "jane@example.com" }], { organizer: { email: "someone@evil.example" }, attendees: [{ email: "bellucci@spiralny.com", self: true, responseStatus: "needsAction" }, outsider, { email: "jane@example.com" }] }));
    await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    expect(await appts()).toEqual([]);
    expect(await events()).toEqual([]);
    // Once Marcel accepts it, it's his meeting too.
    cal.set(meeting("x1", at(30), [{ email: "jane@example.com" }], { organizer: { email: "someone@evil.example" }, attendees: [{ email: "bellucci@spiralny.com", self: true, responseStatus: "accepted" }, outsider, { email: "jane@example.com" }] }));
    await syncCalendar({ db, calendar: cal.api, calendarId: "primary" });
    expect(await appts()).toHaveLength(1);
  });

  it("a reminder only ever links to a known meeting service", () => {
    expect(ourMeeting({ id: "x", organizer: { email: "team@spiralny.com" } })).toBe(true);
    expect(ourMeeting({ id: "x", organizer: { self: true } })).toBe(true);
    expect(ourMeeting({ id: "x", organizer: { email: "a@b.example" }, attendees: [{ email: "m@spiralny.com", self: true, responseStatus: "tentative" }] })).toBe(false);
    expect(placeOf({ id: "x", location: "Join: https://us02web.zoom.us/j/123?pwd=x" })).toBe("https://us02web.zoom.us/j/123?pwd=x");
    expect(placeOf({ id: "x", location: "https://evil.example/login", hangoutLink: "https://meet.google.com/abc" })).toBe("https://meet.google.com/abc");
    expect(placeOf({ id: "x", location: "evil.example/login" })).toBeNull();
    expect(placeOf({ id: "x", location: "http://zoom.us/j/1" })).toBeNull(); // not https
    expect(placeOf({ id: "x", hangoutLink: "https://meet.google.com.evil.example/x" })).toBeNull();
  });
});
