/**
 * Bulk Assign says which leads it `changed`, so Undo puts back only those and "a teammate's change in
 * between stays". But assign() answers { ok: true } when the lead already had that assignee (nothing
 * changed), and bulkAssign counts every ok as changed. A lead a teammate assigned to X after the list
 * was loaded is reported as changed by "Assign to X"; the bar's Undo then assigns it back to whoever
 * the stale list showed, undoing the teammate's own assignment.
 * Now: assign() and addTag() say whether they `changed` anything, and only those are reported (and undone).
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { bulkAssign, bulkTag } from "@/lib/leads/bulk";
import { addTag } from "@/lib/leads/messaging";

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, role, full_name) values ($1, 'me@spiralny.com', 'owner', 'Marcel'), ($2, 'sam@spiralny.com', 'team', 'Sam')", [ME, SAM]);
});
afterEach(async () => db.close());

it("a lead that already had that assignee isn't reported as changed (so Undo leaves it alone)", async () => {
  const [{ id: a }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('A', 'a@x.com', 'website') returning id");
  const [{ id: b }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('B', 'b@x.com', 'website') returning id");
  // Sam assigned A to himself after the list was loaded (it still shows A unassigned).
  await db.query("update spiral.people set assigned_to = $2 where id = $1", [a, SAM]);
  const r = await bulkAssign(db, ME, { ids: [a, b], userId: SAM });
  expect(r).toMatchObject({ ok: true });
  if (!r.ok) return;
  expect(r.changed).toEqual([b]);
});

it("a lead that already had the tag isn't reported as tagged", async () => {
  const [{ id: a }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('A', 'a@x.com', 'website') returning id");
  const [{ id: b }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('B', 'b@x.com', 'website') returning id");
  await addTag(db, SAM, { id: a, name: "VIP" });
  const r = await bulkTag(db, ME, { ids: [a, b], name: "vip", sure: true });
  expect(r).toMatchObject({ ok: true, done: 1, skipped: 1, changed: [b] });
});
