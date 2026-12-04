/**
 * The last round made an opportunity's time "the newest of its stage moving, its status changing
 * and any edit" (updatedAt included). Placement reads that time as activity (lastActivity →
 * DORMANT_DAYS), so a bulk edit in HighLevel (opportunities reassigned to another user when a
 * teammate leaves, a value or custom field filled in) makes leads nobody has heard from in years
 * land in the open stages instead of Not interested. updatedAt should only stand in when
 * HighLevel gives neither a stage nor a status change time.
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("an opportunity only edited (reassigned) recently doesn't make a two-year-old lead look active", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("old", { firstName: "Olga", email: "olga@example.com", lastActivity: daysAgo(700), dateAdded: daysAgo(720) }));
  w.opportunities.push({
    id: "o-old",
    contactId: "old",
    pipelineId: "pipe",
    pipelineStageId: "st-Warm",
    status: "open",
    createdAt: daysAgo(720),
    lastStageChangeAt: daysAgo(700),
    lastStatusChangeAt: null,
    // Yesterday the team reassigned every open opportunity to the new recruiter.
    updatedAt: daysAgo(1),
  });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select stage from spiral.people where email = 'olga@example.com'")).toEqual([{ stage: "not_interested" }]);
});
