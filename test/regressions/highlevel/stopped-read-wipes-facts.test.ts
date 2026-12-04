/**
 * Regression (a bug fixed in review): "Read everything again" clears every contact's facts as its signals phase begins. Stopped
 * there (Settings → Stop), the facts stay empty, and the change checks that resume every 10
 * minutes recompute reasons for each contact that changes from those empty facts: someone brought
 * over because they filled a form loses every reason, and from then on their new HighLevel notes
 * and emails are never copied (people() only takes contacts with reasons).
 */
import { afterEach, expect, it } from "vitest";
import { runSlice, startRun, stopRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, NOW, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a stopped full read never makes the change checks forget why someone came across", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("ben", { firstName: "Ben", email: "ben@example.com", lastActivity: daysAgo(2) }));
  w.submissions.push({ id: "s-ben", contactId: "ben", formId: "f-contact", createdAt: daysAgo(12), others: { email: "ben@example.com" } });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select reasons from spiral.highlevel_contacts where contact_id = 'ben'")).toEqual([{ reasons: ["form"] }]);

  // "Read everything again", stopped a few steps in (its signals phase had begun).
  await startRun(db, "import", null, { full: true });
  for (let i = 0; i < 3; i++) await runSlice(s.deps, 0);
  await stopRun(db);
  // The facts in use stay as they were; the new read's facts wait apart until it finishes.
  const [kept] = await db.query<{ facts: Record<string, unknown> }>("select facts from spiral.highlevel_contacts where contact_id = 'ben'");
  expect(Object.keys(kept.facts).length).toBeGreaterThan(0);

  // In HighLevel, Marcel adds a note to Ben; the change checks carry on.
  const later = new Date(NOW.getTime() + 60_000).toISOString();
  w.notes.ben = [{ id: "n-ben", body: "Wants to start in January.", userId: "u-marcel", dateAdded: later }];
  w.contacts[0].dateUpdated = later;
  s.deps.now = () => new Date(NOW.getTime() + 20 * 60_000);
  await startRun(db, "changes", null);
  await s.runToEnd();

  expect(await db.query("select body from spiral.lead_notes where external_id = 'n-ben'")).toEqual([{ body: "Wants to start in January." }]);
  expect(await db.query("select reasons from spiral.highlevel_contacts where contact_id = 'ben'")).toEqual([{ reasons: ["form"] }]);
});
