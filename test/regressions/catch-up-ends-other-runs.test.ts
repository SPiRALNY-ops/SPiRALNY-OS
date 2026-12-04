/**
 * Regression (a bug fixed in review): "Start it for them" (catchUpMeetings) writes a fresh appointment.booked event, dated now, for
 * meetings booked long ago. It is meant for one automation only (forAutomation), but handleEvent's
 * step 1 (runs this event ends) reads it like any booking: every active run of the lead's *other*
 * automations that stops on "booked" (thinking_follow_up, new_lead_first_contact, ...) ends with
 * "they booked a meeting", though nothing was booked.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { catchUpMeetings, processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";
import { LIBRARY } from "@/lib/automations/library";

const TZ = "America/New_York";
let db: Db;
let clock: Date;
let deps: EngineDeps;

beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await syncLibrary(db, LIBRARY);
  clock = new Date(Date.now() + 1000);
  deps = { db, timeZone: TZ, appUrl: "https://os.spiralny.com", encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
});
afterEach(async () => db.close());

const tickAll = async () => {
  for (let i = 0; i < 10; i++) {
    const e = await processEvents(deps);
    const r = await runDue(deps, { budgetMs: 0 });
    if (!e.processed && !r.claimed) return;
  }
};

it("catching up a meeting automation leaves the lead's other runs alone", async () => {
  const [{ id }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane Doe', 'jane@example.com', '9175550123', 'website', 'contacted') returning id",
  );
  // A meeting booked a week ago, for next week.
  await db.query(
    "insert into spiral.appointments (person_id, source, external_id, title, starts_at, status, created_at) values ($1, 'google', 'ev1|jane@example.com', 'Call', $2, 'confirmed', now() - interval '7 days')",
    [id, new Date(Date.now() + 7 * 86_400_000).toISOString()],
  );
  // Today the team moves them to "Thinking it over": the follow-ups start.
  await setMode(db, "thinking_follow_up", "on", null);
  await new Promise((r) => setTimeout(r, 20));
  clock = new Date();
  await db.query("update spiral.people set stage = 'thinking' where id = $1", [id]);
  await emit(db, { type: "stage.changed", personId: id, data: { from: "contacted", to: "thinking", reason: "hand" }, at: clock });
  await tickAll();
  const before = await db.query<{ status: string }>("select r.status from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id where a.key = 'thinking_follow_up'");
  expect(before).toEqual([{ status: "active" }]);

  // Marcel switches the reminders on and presses "Start it for them".
  await new Promise((r) => setTimeout(r, 20));
  await setMode(db, "appointment_reminders", "on", null);
  await new Promise((r) => setTimeout(r, 20));
  clock = new Date();
  expect(await catchUpMeetings(db, "appointment_reminders")).toEqual({ ok: true, queued: 1 });
  await processEvents(deps);

  const after = await db.query<{ status: string; exit_reason: string | null }>(
    "select r.status, r.exit_reason from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id where a.key = 'thinking_follow_up'",
  );
  expect(after).toEqual([{ status: "active", exit_reason: null }]);
});

it("the calendar's first read (which only fills in) doesn't end runs as if the lead had just booked", async () => {
  const { syncCalendar } = await import("@/lib/calendar/sync");
  const [{ id }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane Doe', 'jane@example.com', '9175550123', 'website', 'contacted') returning id",
  );
  await setMode(db, "thinking_follow_up", "on", null);
  await new Promise((r) => setTimeout(r, 20));
  clock = new Date();
  await db.query("update spiral.people set stage = 'thinking' where id = $1", [id]);
  await emit(db, { type: "stage.changed", personId: id, data: { from: "contacted", to: "thinking", reason: "hand" }, at: clock });
  await tickAll();
  await new Promise((r) => setTimeout(r, 20));
  // OpsLabs connects Marcel's calendar. It holds the meeting Jane had with him two weeks ago.
  const start = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const calendar = {
    async events() {
      return {
        nextSyncToken: "t1",
        items: [
          {
            id: "m1",
            status: "confirmed",
            start: { dateTime: start },
            end: { dateTime: start },
            attendees: [{ email: "bellucci@spiralny.com", self: true, organizer: true }, { email: "jane@example.com", responseStatus: "accepted" }],
          },
        ],
      };
    },
  } as never;
  expect(await syncCalendar({ db, calendar, calendarId: "primary" })).toMatchObject({ first: true });
  await processEvents(deps);
  const after = await db.query<{ status: string; exit_reason: string | null }>(
    "select r.status, r.exit_reason from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id where a.key = 'thinking_follow_up'",
  );
  expect(after).toEqual([{ status: "active", exit_reason: null }]);
});
