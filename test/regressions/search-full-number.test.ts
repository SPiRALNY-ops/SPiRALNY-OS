/**
 * US numbers are stored as their 10 digits ("9175550123", lib/phone.ts toStoredPhone), but the
 * board/list search (lib/leads/queries.ts filterSql) and Quick find (app/(os)/find-actions.ts) match
 * `phone like '%<every digit typed>%'`. A number typed or pasted the way it's written on a caller ID,
 * a team alert or a business card, "+1 (917) 555-0123" or "1-917-555-0123", keeps the leading 1, so the
 * lead is not found.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { parseLeadsParams } from "@/lib/leads/params";
import { readList } from "@/lib/leads/queries";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("finds a lead by their number written with the country code", async () => {
  await db.query("insert into spiral.people (full_name, phone, origin, stage) values ('Jane Doe', '9175550123', 'phone', 'new')");
  const clock = { today: "2026-12-04", tz: "America/New_York", now: new Date("2026-12-04T15:00:00Z") };
  const find = async (q: string) => (await readList(db, { ...parseLeadsParams({}).filters, q }, "11111111-1111-4111-8111-111111111111", "newest", 50, clock)).rows.map((r) => r.name);
  expect(await find("(917) 555-0123")).toEqual(["Jane Doe"]);
  expect(await find("+1 (917) 555-0123")).toEqual(["Jane Doe"]);
  expect(await find("+19175550123")).toEqual(["Jane Doe"]);
});
