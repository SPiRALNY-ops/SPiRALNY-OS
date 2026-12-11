/**
 * Review round 6's smaller findings, one test each:
 * - A task on a lead taken off the board could still be ticked, reopened or deleted.
 * - When Gmail's history had run out, the catch-up read info@ newest first: a reply typed in Gmail
 *   was read before the lead's email it answers, so it never counted as contact.
 * - A meeting moved with its place taken off kept the old place in its reminders.
 * - HighLevel's form answers were asked for from the UTC date of the last check, which HighLevel may
 *   read on New York's clock (an evening's answers missed).
 * - Declining a set-up didn't mention a Google account asked for that Google never answered about.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { addTask, completeTask, deleteTask, removeLead, reopenTask } from "@/lib/leads/mutations";
import { importMail } from "@/lib/messaging/inbound";
import { HistoryExpired } from "@/lib/sources/gmail-workspace";
import { writeMarker } from "@/lib/sync/lease";
import { processEvents, runDue, setMode, syncLibrary } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";
import { LIBRARY } from "@/lib/automations/library";
import { dayBefore } from "@/lib/highlevel/run";
import { declineOnboarding } from "@/lib/onboarding/store";
import { fakeMailbox } from "./fake-mailbox";

const ME = "11111111-1111-4111-8111-111111111111";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'me@spiralny.com', 'Mia', 'owner')", [ME]);
});
afterEach(async () => db.close());

const lead = async (email = "jane@x.com") =>
  (await db.query<{ id: string }>("insert into spiral.people (full_name, email, phone, origin, stage, kind) values ('Jane Doe', $1, '+19175550123', 'website', 'new', 'lead') returning id", [email]))[0].id;

it("a task on a lead taken off the board stays as it was", async () => {
  const id = await lead();
  await addTask(db, ME, { id, title: "Call back", dueOn: null, assignedTo: null });
  await addTask(db, ME, { id, title: "Send the plan", dueOn: null, assignedTo: null });
  const [a, b] = await db.query<{ id: string }>("select id from spiral.lead_tasks order by title");
  await completeTask(db, ME, { taskId: b.id });
  await removeLead(db, ME, { id });
  expect(await completeTask(db, ME, { taskId: a.id })).toMatchObject({ ok: false });
  expect(await reopenTask(db, ME, { taskId: b.id })).toMatchObject({ ok: false });
  expect(await deleteTask(db, ME, { taskId: a.id })).toMatchObject({ ok: false });
  expect(await db.query("select title, done_at is not null as done from spiral.lead_tasks order by title")).toEqual([
    { title: "Call back", done: false },
    { title: "Send the plan", done: true },
  ]);
});

it("after Gmail's history ran out, a reply typed in Gmail is read after the email it answers, and counts", async () => {
  const jane = await lead();
  await writeMarker(db, "gmail_history_id", "100");
  await writeMarker(db, "gmail_import_at", new Date(Date.now() - 3600_000).toISOString());
  const box = fakeMailbox();
  const t0 = Date.now() - 30 * 60_000;
  box.deliver({ id: "q1", threadId: "t1", labels: ["INBOX"], at: t0, headers: { From: "jane@x.com", To: "info@spiralny.com", Subject: "Question", "Message-ID": "<q1@x.com>" }, text: "Hi?" });
  box.deliver({ id: "r1", threadId: "t1", labels: ["SENT"], at: t0 + 60_000, headers: { From: "info@spiralny.com", To: "jane@x.com", "In-Reply-To": "<q1@x.com>" }, text: "Hello!" });
  // History is gone; Gmail's list comes newest first.
  const all = await box.search("", 500);
  const expired = {
    ...box,
    messagesAddedSince: async () => {
      throw new HistoryExpired();
    },
    search: async () => [...all].reverse(),
  };
  await importMail({ db, mailbox: expired, mailAddress: "info@spiralny.com" });
  expect(await db.query("select direction from spiral.messages order by created_at")).toEqual([{ direction: "in" }, { direction: "out" }]);
  expect((await db.query<{ stage: string }>("select stage from spiral.people where id = $1", [jane]))[0].stage).toBe("contacted");
});

it("a meeting moved with its place taken off no longer names the old place", async () => {
  await syncLibrary(db, LIBRARY);
  await setMode(db, "appointment_reminders", "on", null);
  const clock = new Date(Date.now() + 1000);
  const deps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
  const id = await lead();
  const start = new Date(clock.getTime() + 3 * 86_400_000);
  const [{ id: appt }] = await db.query<{ id: string }>(
    "insert into spiral.appointments (person_id, source, external_id, calendar, title, starts_at, status, location) values ($1, 'google', 'ev1', 'Marcel', 'Call', $2, 'confirmed', '1 Main St') returning id",
    [id, start.toISOString()],
  );
  await emit(db, { type: "appointment.booked", personId: id, data: { appointmentId: appt, startsAt: start.toISOString(), place: "1 Main St" }, at: clock });
  await processEvents(deps);
  await runDue(deps, { budgetMs: 0 });
  const place = async () => (await db.query<{ place: string | null }>("select context->>'place' as place from spiral.automation_runs where person_id = $1", [id]))[0].place;
  expect(await place()).toBe("1 Main St");
  // Moved a day later, now on the phone: the calendar's event carries no place.
  const moved = new Date(start.getTime() + 86_400_000);
  await emit(db, { type: "appointment.changed", personId: id, data: { appointmentId: appt, startsAt: moved.toISOString() }, at: clock });
  await processEvents(deps);
  expect(await place()).toBeNull();
});

it("HighLevel's form answers are asked for from the day before the last check", () => {
  // 7:05 PM in New York on Dec 3 is already Dec 4 in UTC: asking from Dec 4 could miss that evening.
  expect(dayBefore("2026-12-04T00:05:00.000Z")).toBe("2026-12-03");
  expect(dayBefore("2026-12-04T23:00:00.000Z")).toBe("2026-12-03");
});

it("declining says a Google account asked for with no answer back may exist", async () => {
  const id = await lead();
  const [{ id: o }] = await db.query<{ id: string }>(
    `insert into spiral.onboardings (person_id, form_slug, form_name, accounts, first_name, last_name, google_email, status, steps)
     values ($1, 'welcome', 'Welcome', '{google,wordpress}', 'Jane', 'Doe', 'janedoe@spiralny.com', 'needs_attention', $2::jsonb) returning id`,
    [id, JSON.stringify({ google: { state: "creating", at: new Date().toISOString() } })],
  );
  const r = await declineOnboarding(db, o, ME);
  expect(r).toMatchObject({ ok: true, made: [expect.stringContaining("their Google account janedoe@spiralny.com, if Google made it")] });
});
