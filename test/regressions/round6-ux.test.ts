/**
 * Review round 6's UX audit, the parts that are logic underneath:
 * - "Tasks due" listed leads newest first, so the most overdue task wasn't on top. Now "Task due
 *   first" orders by the earliest open task (a day with no time counts at its end) and is the default
 *   under ?show=due; a chip keeps its own order unless one was chosen by hand.
 * - "Mark as unread" was offered on a lead with nothing of theirs to mark: the record now says
 *   whether they've written (`theyWrote`; an auto-reply doesn't count).
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { defaultSort, leadsHref, parseLeadsParams } from "@/lib/leads/params";
import { readList, readRecord } from "@/lib/leads/queries";

const ME = "11111111-1111-4111-8111-111111111111";
const clock = { today: "2026-12-04", tz: "America/New_York", now: new Date("2026-12-04T15:00:00Z") };
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

const lead = async (name: string, firstSeen: string) =>
  (await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage, first_seen_at) values ($1, $2, 'website', 'new', $3) returning id", [name, `${name.toLowerCase()}@x.com`, firstSeen]))[0].id;
const task = (id: string, dueOn: string | null, dueTime: string | null = null, done = false) =>
  db.query("insert into spiral.lead_tasks (person_id, title, due_on, due_time, done_at) values ($1, 'Call', $2, $3, $4)", [id, dueOn, dueTime, done ? new Date().toISOString() : null]);

it("Task due first puts the most overdue first, and is what Tasks due opens in", async () => {
  const newest = await lead("Newest", "2026-12-03T12:00:00Z");
  const late = await lead("Late", "2026-11-01T12:00:00Z");
  const today = await lead("Today", "2026-11-20T12:00:00Z");
  const todayAt9 = await lead("Nine", "2026-11-21T12:00:00Z");
  await task(newest, "2026-12-10");
  await task(late, "2026-12-01");
  await task(late, "2026-11-25", null, true); // a finished one never counts
  await task(today, "2026-12-04");
  await task(todayAt9, "2026-12-04", "09:00");
  const names = async (sort: "due" | "newest") => (await readList(db, parseLeadsParams({}).filters, ME, sort, 50, clock)).rows.map((r) => r.name);
  expect(await names("due")).toEqual(["Late", "Nine", "Today", "Newest"]);
  expect(await names("newest")).toEqual(["Newest", "Nine", "Today", "Late"]);

  // The order follows the chip, unless one was chosen by hand.
  expect(parseLeadsParams({ show: "due" }).sort).toBe("due");
  expect(defaultSort(null)).toBe("newest");
  const list = parseLeadsParams({ view: "list" });
  expect(leadsHref(list, { filters: { show: "due" } })).toBe("/leads?view=list&show=due");
  expect(parseLeadsParams({ view: "list", show: "due", sort: "newest" }).sort).toBe("newest");
  expect(leadsHref(parseLeadsParams({ view: "list", sort: "name" }), { filters: { show: "due" } })).toBe("/leads?view=list&show=due&sort=name");
});

it("a lead's record says whether they've written (an auto-reply alone isn't them writing)", async () => {
  const quiet = await lead("Quiet", "2026-12-01T12:00:00Z");
  await db.query("insert into spiral.messages (person_id, channel, direction, purpose, status, body_text, provider) values ($1, 'email', 'out', 'conversation', 'sent', 'Hello', 'gmail')", [quiet]);
  await db.query("insert into spiral.messages (person_id, channel, direction, purpose, status, body_text, provider, is_auto_reply) values ($1, 'email', 'in', 'conversation', 'received', 'Out of office', 'gmail', true)", [quiet]);
  expect((await readRecord(db, quiet, ME, clock))?.theyWrote).toBe(false);
  await db.query("insert into spiral.messages (person_id, channel, direction, purpose, status, body_text, provider) values ($1, 'sms', 'in', 'conversation', 'received', 'Hi', 'twilio')", [quiet]);
  expect((await readRecord(db, quiet, ME, clock))?.theyWrote).toBe(true);
});
