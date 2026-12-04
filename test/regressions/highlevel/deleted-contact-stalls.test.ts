/**
 * Regression (a bug fixed in review): in the people phase, a contact HighLevel no longer has (deleted or merged away after it was
 * archived) makes GET /contacts/{id}/notes answer 404. readPerson isn't inside the per-contact
 * try/catch, so the whole step fails, three times, and the run ends in error. The archive row stays
 * selected with no person, so every later change check picks it up again and fails the same way:
 * HighLevel's new leads and opt-outs stop coming across for good.
 */
import { afterEach, expect, it } from "vitest";
import { highLevel } from "@/lib/sources/highlevel";
import { runSlice, startRun } from "@/lib/highlevel/run";
import type { Fetch } from "@/lib/sources/http";
import { contact, emptyWorld, NOW, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a contact deleted in HighLevel never stops the change checks", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("ann", { firstName: "Ann", email: "ann@example.com", tags: ["spiralny agent"] }));
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();

  // A new lead fills a form in HighLevel; the team deletes them as a duplicate a moment later.
  const later = new Date(NOW.getTime() + 60_000).toISOString();
  w.contacts.push(contact("zed", { firstName: "Zed", email: "zed@example.com", dateAdded: later, dateUpdated: later, lastActivity: later }));
  w.submissions.push({ id: "s-zed", contactId: "zed", formId: "f-contact", createdAt: later, others: { email: "zed@example.com" } });
  const deleted = new Set(["zed"]);
  const hlFetch: Fetch = async (input, init) => {
    const m = /^\/contacts\/([^/]+)\/notes$/.exec(new URL(String(input)).pathname);
    if (m && deleted.has(m[1])) return new Response(JSON.stringify({ statusCode: 400, message: "Contact not found" }), { status: 400, headers: { "content-type": "application/json" } });
    return s.fake.fetchFn(input, init);
  };
  s.deps.hl = highLevel(hlFetch, { token: "pit-test", locationId: "loc1" }, { minGapMs: 0, sleep: async () => {} });
  s.deps.now = () => new Date(NOW.getTime() + 20 * 60_000);

  const finish = async () => {
    for (let i = 0; i < 200; i++) {
      const r = await runSlice(s.deps, 60_000);
      if (r.status !== "running") return r.status;
    }
    return "never finished";
  };
  await startRun(db, "changes", null);
  const first = await finish();
  // HighLevel no longer lists Zed at all; the next check runs.
  w.contacts.pop();
  await db.query("update spiral.highlevel_runs set started_at = started_at - interval '11 minutes'");
  await startRun(db, "changes", null);
  const second = await finish();
  const [last] = await db.query<{ error: string | null; failed: number | null }>("select error, (counts->>'failed')::int as failed from spiral.highlevel_runs order by id desc limit 1");
  // And it isn't read (and counted failed) again on every check after (review round 4).
  expect({ first, second, error: last.error, againFailed: last.failed ?? 0 }).toEqual({ first: "done", second: "done", error: null, againFailed: 0 });
});
