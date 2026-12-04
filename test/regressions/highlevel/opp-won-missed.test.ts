/**
 * Regression (a bug fixed in review): a change check keeps the stored opportunity when the new one has the same `at`
 * (mergeFacts: a.opp.at >= b.opp.at keeps a). `at` is lastStageChangeAt, which doesn't move when
 * an opportunity is only marked Won (or Lost) without changing its pipeline stage, so an agent the
 * team marks Won in HighLevel during the side-by-side week never moves to Signed in Spiral OS
 * (only a full "Read everything again" notices).
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, NOW, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("an opportunity marked Won in HighLevel moves the person to Signed on the next change check", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("kim", { firstName: "Kim", email: "kim@example.com", lastActivity: daysAgo(2) }));
  const stageAt = daysAgo(5);
  w.opportunities.push({ id: "o-kim", contactId: "kim", pipelineId: "pipe", pipelineStageId: "st-Interviewed", status: "open", createdAt: daysAgo(20), updatedAt: stageAt, lastStageChangeAt: stageAt });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select stage from spiral.people where email = 'kim@example.com'")).toEqual([{ stage: "thinking" }]);

  // In HighLevel, the team marks Kim's opportunity Won (same stage, so lastStageChangeAt stays).
  const o = w.opportunities[0];
  o.status = "won";
  o.updatedAt = new Date(NOW.getTime() + 60_000).toISOString();
  await startRun(db, "changes", null);
  await s.runToEnd();
  expect(await db.query("select stage, kind from spiral.people where email = 'kim@example.com'")).toEqual([{ stage: "signed", kind: "agent" }]);
});
