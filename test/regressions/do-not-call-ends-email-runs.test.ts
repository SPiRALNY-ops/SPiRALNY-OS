/**
 * Regression (a bug fixed in review): suppress() emits "opted_out" for every channel, "call" included, and both eventExit and
 * stateExit read any opt-out as "they opted out". Marking someone "do not call" (by hand in Settings,
 * or HighLevel's call-only DND copied by the change check) ends their email and text automations
 * (the welcome, appointment reminders, follow-ups), though they asked only not to be phoned.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";
import { LIBRARY } from "@/lib/automations/library";
import { suppress } from "@/lib/messaging/outbox";

let db: Db;
let clock: Date;
let deps: EngineDeps;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await syncLibrary(db, LIBRARY);
  deps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
});
afterEach(async () => db.close());

it("a 'do not call' leaves the lead's email follow-ups running", async () => {
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane', 'jane@x.com', '9175550123', 'website', 'thinking') returning id");
  await setMode(db, "thinking_follow_up", "on", null);
  await new Promise((r) => setTimeout(r, 20));
  clock = new Date();
  await emit(db, { type: "stage.changed", personId: id, data: { from: "contacted", to: "thinking", reason: "hand" }, at: clock });
  await processEvents(deps);
  await runDue(deps, { budgetMs: 0 });
  await new Promise((r) => setTimeout(r, 20));
  await suppress(db, { channel: "call", address: "+19175550123", reason: "by_hand", personId: id });
  await processEvents(deps);
  const [run] = await db.query<{ status: string; exit_reason: string | null }>("select status, exit_reason from spiral.automation_runs where person_id = $1", [id]);
  expect(run).toEqual({ status: "active", exit_reason: null });
});
