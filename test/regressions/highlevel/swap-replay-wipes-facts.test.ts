/**
 * A full read's last mail page swaps the staged facts in (swapStagedFacts), then the run's cursor
 * is saved. If that save never lands (the server stops between the two, or a second server took
 * the lease while the first waited on HighLevel), the next slice replays the same page: facts_next
 * is null by then, and the swap's `or facts <> '{}'` sets every other contact's facts to {}.
 * The reasons phase that follows then drops every reason that came from forms, meetings or the
 * pipeline.
 */
import { afterEach, expect, it } from "vitest";
import { runSlice, startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("replaying the last mail page of a full read never wipes the facts", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("ben", { firstName: "Ben", email: "ben@example.com", lastActivity: daysAgo(2) }));
  w.submissions.push({ id: "s-ben", contactId: "ben", formId: "f-contact", createdAt: daysAgo(12), others: { email: "ben@example.com" } });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();

  // "Read everything again", stepped until the signals phase is on its mail step.
  await startRun(db, "import", null, { full: true });
  let snap: Record<string, unknown> | undefined;
  for (let i = 0; i < 50; i++) {
    const [r] = await db.query<{ id: number; phase: string; cursor: { step?: string } }>(
      "select id, phase, cursor, progress, counts from spiral.highlevel_runs where status = 'running' order by id desc limit 1",
    );
    if (r.phase === "signals" && r.cursor.step === "mail") {
      snap = r as unknown as Record<string, unknown>;
      break;
    }
    await runSlice(s.deps, 0);
  }
  expect(snap).toBeDefined();
  // The last mail page: facts swapped in, the run moves on to reasons.
  await runSlice(s.deps, 0);
  const [after] = await db.query<{ facts: Record<string, unknown> }>("select facts from spiral.highlevel_contacts where contact_id = 'ben'");
  expect(after.facts.forms).toEqual(["Contact Form"]);

  // The save that recorded it is lost (the server stopped first): the run is still on that page.
  await db.query("update spiral.highlevel_runs set phase = $2, cursor = $3::jsonb, progress = $4::jsonb where id = $1", [
    snap!.id,
    snap!.phase,
    JSON.stringify(snap!.cursor),
    JSON.stringify(snap!.progress),
  ]);
  await runSlice(s.deps, 0);

  const [replayed] = await db.query<{ facts: Record<string, unknown> }>("select facts from spiral.highlevel_contacts where contact_id = 'ben'");
  expect(replayed.facts.forms).toEqual(["Contact Form"]);
  await s.runToEnd();
  expect(await db.query("select reasons from spiral.highlevel_contacts where contact_id = 'ben'")).toEqual([{ reasons: ["form"] }]);
});
