/**
 * saveContacts re-applies every channel a HighLevel contact is opted out of each time the contact is
 * saved (`for (const ch of now) suppress(... "imported")`), not only a channel newly blocked in
 * HighLevel. When Marcel lifts an imported opt-out in Spiral OS (allowed: liftProblem has no rule
 * for "imported"), or the lead texts START, the next read of that contact (any change check after
 * HighLevel touches the contact, "Read everything again", the cutover's final import) puts the
 * opt-out back, silently: Spiral OS stops emailing someone the team deliberately allowed again.
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { setOptOut } from "@/lib/leads/messaging";
import { contact, daysAgo, emptyWorld, OWNER, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("an imported opt-out Marcel lifted stays lifted while HighLevel's DND hasn't changed", async () => {
  const w = emptyWorld();
  // Amy unsubscribed from HighLevel's newsletter last year (email DND); she filled the contact form.
  w.contacts.push(contact("amy", { firstName: "Amy", email: "amy@example.com", dndSettings: { Email: { status: "active" } }, lastActivity: daysAgo(3) }));
  w.submissions.push({ id: "s-amy", contactId: "amy", formId: "f-contact", createdAt: daysAgo(3), others: { email: "amy@example.com" } });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select reason from spiral.suppressions where address = 'amy@example.com'")).toEqual([{ reason: "imported" }]);

  // Amy writes in asking to hear from Spiral NY again; Marcel lifts the opt-out.
  const [{ id }] = await db.query<{ id: string }>("select id from spiral.people where email = 'amy@example.com'");
  expect(await setOptOut(db, OWNER, { id, channel: "email", optedOut: false })).toEqual({ ok: true });
  expect(await db.query("select 1 from spiral.suppressions where address = 'amy@example.com'")).toEqual([]);

  // The cutover's final "Read everything again": nothing about Amy changed in HighLevel.
  await startRun(db, "import", null, { full: true });
  await s.runToEnd();
  expect(await db.query("select reason from spiral.suppressions where address = 'amy@example.com'")).toEqual([]);
});
