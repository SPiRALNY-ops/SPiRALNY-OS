/**
 * A meeting moved while its reminder run is claimed by runDue (a second server, an overlapping
 * tick): handleEvent re-times the wait (context, next_run_at, due_at) but leaves pc alone, and
 * advanceRun's step transaction checks only `cur.pc !== pc`, so it carries on with the claim's stale
 * context and dueAt. The "in 1 hour" email and text go out now for a meeting that moved to tomorrow,
 * and the new hour reminder never goes (the run has already passed that step).
 * Now: the step checks the run's context too, and lets go of a claim whose meeting moved.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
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
  clock = new Date();
  deps = { db, timeZone: TZ, appUrl: "https://os.spiralny.com", encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
});
afterEach(async () => {
  await db.close();
});

const tickAll = async () => {
  for (let i = 0; i < 10; i++) {
    const e = await processEvents(deps);
    const r = await runDue(deps, { budgetMs: 0 });
    if (!e.processed && !r.claimed) return;
  }
};

it("a meeting moved while its run is claimed: no 'in 1 hour' reminder for the old time, and the wait follows the new time", async () => {
  await setMode(db, "appointment_reminders", "on", null);
  clock = new Date(Date.now() + 1000);
  const [{ id }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, stage, kind) values ('Jane Doe', 'jane.race@example.com', '+19175550123', 'website', 'new', 'lead') returning id",
  );
  const start = new Date(clock.getTime() + 3 * 3600_000);
  const [{ id: appt }] = await db.query<{ id: string }>(
    "insert into spiral.appointments (person_id, source, external_id, calendar, title, starts_at, status, location) values ($1, 'google', 'ev-race', 'Marcel', 'Call', $2, 'confirmed', 'https://meet.google.com/abc') returning id",
    [id, start.toISOString()],
  );
  await emit(db, { type: "appointment.booked", personId: id, data: { appointmentId: appt, startsAt: start.toISOString(), place: "https://meet.google.com/abc" }, at: clock });
  await tickAll();
  const steps = async () =>
    (await db.query<{ automation_step: string }>("select automation_step from spiral.messages where person_id = $1 and automation_run_id is not null order by created_at, id", [id])).map(
      (m) => m.automation_step,
    );
  expect(await steps()).toEqual(["confirm_email", "confirm_text"]);

  // The hour before: the run is due. Meanwhile Marcel moves the meeting to tomorrow.
  clock = new Date(start.getTime() - 3600_000);
  const tomorrow = new Date(start.getTime() + 24 * 3600_000);
  await db.query("update spiral.appointments set starts_at = $2 where id = $1", [appt, tomorrow.toISOString()]);
  await emit(db, { type: "appointment.changed", personId: id, data: { appointmentId: appt, startsAt: tomorrow.toISOString() }, at: clock });

  // runDue claims the run; before its first step's transaction, the events tick (another server)
  // reads the move and re-times the run.
  let raced = false;
  const proxy: Db = {
    kind: db.kind,
    query: (text, params) => db.query(text, params),
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
    transaction: async (fn) => {
      if (!raced) {
        raced = true;
        const e = await processEvents(deps);
        expect(e.processed).toBeGreaterThan(0);
      }
      return db.transaction(fn);
    },
  };
  await runDue({ ...deps, db: proxy }, { budgetMs: 0 });
  expect(raced).toBe(true);

  // Correct: nothing more went out, and the run waits for an hour before the new time.
  expect(await steps()).toEqual(["confirm_email", "confirm_text"]);
  const [r] = await db.query<{ next_run_at: Date }>("select next_run_at from spiral.automation_runs where person_id = $1 and status = 'active'", [id]);
  expect(new Date(r.next_run_at).toISOString()).toBe(new Date(tomorrow.getTime() - 3600_000).toISOString());
});
