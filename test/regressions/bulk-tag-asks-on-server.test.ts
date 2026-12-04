/**
 * Tagging many leads with a tag that starts an automation that's On asked first only in the browser,
 * from the tag list it had loaded: picked before the list arrived (or after it failed), a new tag, or
 * an automation that starts on any tag (no tag named, which `automationsByTag` left out) tagged them
 * all without the question, and the automation emailed every one. The server now asks
 * (`code: "starts"`) unless the call says `sure`.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { createAutomation, publishDraft } from "@/lib/automations/builder";
import { setMode } from "@/lib/automations/engine";
import { automationsByTag } from "@/lib/automations/queries";
import { bulkTag } from "@/lib/leads/bulk";

const ME = "11111111-1111-4111-8111-111111111111";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("asks before tagging many with a tag that starts an automation that's On, any tag included", async () => {
  const made = await createAutomation(db, { name: "Any tag follow-up", folder: null, event: "tag.added" }, ME);
  if (!made.ok) throw new Error(made.error);
  expect(await publishDraft(db, made.key, ME)).toMatchObject({ ok: true });
  const ids: string[] = [];
  for (const n of ["A", "B"]) ids.push((await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ($1, $2, 'website') returning id", [n, `${n}@x.com`]))[0].id);

  // Off: no question, and every tag (even a brand-new one) lists it.
  expect((await automationsByTag(db)).get("Brand new tag").map((a) => a.name)).toEqual(["Any tag follow-up"]);
  expect(await bulkTag(db, ME, { ids, name: "Open house" })).toMatchObject({ ok: true, done: 2 });

  await setMode(db, made.key, "on", ME);
  expect(await bulkTag(db, ME, { ids, name: "Brand new tag" })).toEqual({ ok: false, code: "starts", error: "This tag starts an automation that's On.", starts: ["Any tag follow-up"] });
  expect(await db.query("select count(*)::int as n from spiral.tags where name = 'Brand new tag'")).toEqual([{ n: 0 }]);
  expect(await bulkTag(db, ME, { ids, name: "Brand new tag", sure: true })).toMatchObject({ ok: true, done: 2 });
  // One lead at a time is the lead's own tag row: no question.
  expect(await bulkTag(db, ME, { ids: [ids[0]], name: "Another" })).toMatchObject({ ok: true, done: 1 });
});
