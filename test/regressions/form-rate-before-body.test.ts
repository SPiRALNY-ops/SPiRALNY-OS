/**
 * The public form route read the whole body (up to 12 MB) before the rate limit said no, so a sender
 * over the limit could still make Spiral OS read upload after upload. `overLimit` answers before the
 * body is read, writing nothing; `allowTry` still counts the tries that pass.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { allowTry, LIMITS, overLimit } from "@/lib/forms/security";

const KEY = Buffer.alloc(32, 3);
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("a sender at the limit is turned away before the body is read, and the check writes nothing", async () => {
  const now = new Date();
  for (let i = 0; i < LIMITS[0].max; i++) {
    expect(await overLimit(db, "203.0.113.9", KEY, now)).toBe(false);
    expect(await allowTry(db, "203.0.113.9", KEY, now)).toBe(true);
  }
  const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from spiral.form_hits");
  expect(await overLimit(db, "203.0.113.9", KEY, now)).toBe(true);
  expect(await db.query("select count(*)::int as n from spiral.form_hits")).toEqual([{ n }]);
  // Someone else isn't affected.
  expect(await overLimit(db, "198.51.100.7", KEY, now)).toBe(false);
});
