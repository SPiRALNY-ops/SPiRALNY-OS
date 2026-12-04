/**
 * Regression (a bug fixed in review): the HighLevel change check updates an appointment's time or status (saveAppointment) but
 * emits no appointment.changed / appointment.canceled event. A meeting-reminder run started for
 * that meeting ("Start it for them" on going live, catchUpMeetings) keeps waiting on the old time
 * and then sends "your appointment is in 1 hour" for a meeting HighLevel says was canceled.
 */
import { afterEach, expect, it } from "vitest";
import { catchUpMeetings, processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { LIBRARY } from "@/lib/automations/library";
import { startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, NOW, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a meeting canceled in HighLevel ends the reminder run Spiral OS started for it", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("hal", { firstName: "Hal", email: "hal@example.com", phone: "+19175550108", lastActivity: daysAgo(1) }));
  const inFiveHours = new Date(NOW.getTime() + 5 * 3600_000).toISOString();
  w.events.push({ id: "e-hal", calendarId: "cal1", contactId: "hal", title: "Hal x SPiRALNY", appointmentStatus: "confirmed", startTime: inFiveHours, endTime: inFiveHours, address: "575 Fifth Avenue" });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  const [appt] = await db.query<{ id: string; person_id: string }>("select id, person_id from spiral.appointments where source = 'highlevel'");
  expect(appt).toBeTruthy();

  // Going live with the meeting reminders, and "Start it for them" for meetings already booked.
  await syncLibrary(db, LIBRARY);
  await setMode(db, "appointment_reminders", "on", null);
  expect(await catchUpMeetings(db, "appointment_reminders")).toEqual({ ok: true, queued: 1 });
  const deps: EngineDeps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false };
  expect((await processEvents(deps)).started).toBe(1);
  await runDue(deps, { budgetMs: 0 });
  expect(await db.query("select status from spiral.automation_runs where person_id = $1", [appt.person_id])).toEqual([{ status: "active" }]);

  // Hal cancels in HighLevel; the next change check copies the cancellation.
  w.events[0].appointmentStatus = "cancelled";
  w.contacts[0].dateUpdated = new Date(NOW.getTime() + 60_000).toISOString();
  await startRun(db, "changes", null);
  await s.runToEnd();
  expect(await db.query("select status from spiral.appointments where id = $1", [appt.id])).toEqual([{ status: "canceled" }]);
  await processEvents(deps);

  // An hour before the (canceled) meeting: nothing more may go to Hal.
  const sentBefore = (await db.query<{ step: string }>("select automation_step as step from spiral.messages where person_id = $1 and automation_step is not null order by created_at, automation_step", [appt.person_id])).map((r) => r.step);
  await runDue({ ...deps, now: () => new Date(NOW.getTime() + 4 * 3600_000 + 60_000) }, { budgetMs: 0 });
  const sentAfter = (await db.query<{ step: string }>("select automation_step as step from spiral.messages where person_id = $1 and automation_step is not null order by created_at, automation_step", [appt.person_id])).map((r) => r.step);
  expect(sentAfter, `queued for a canceled meeting: ${sentAfter.slice(sentBefore.length).join(", ")}`).toEqual(sentBefore);
  // The reminders for a canceled meeting must stop.
  expect(await db.query("select status, exit_reason from spiral.automation_runs where person_id = $1", [appt.person_id])).toEqual([
    { status: "exited", exit_reason: "the appointment was canceled" },
  ]);
});
