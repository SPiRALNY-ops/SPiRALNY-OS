/**
 * Review round 6's smaller HighLevel findings:
 * - Any 4xx on a contact's notes set it aside for good (`gone_at`), a passing 422 too; only "not
 *   found" (404, 410, or HighLevel's 400 "Contact not found") does now, and other refusals are tried
 *   again by the next check.
 * - HighLevel lifting an opt-out in the same sync that changed the number removed it at the new
 *   number, leaving the old one blocked.
 */
import { afterEach, expect, it } from "vitest";
import { highLevel } from "@/lib/sources/highlevel";
import { runSlice, startRun } from "@/lib/highlevel/run";
import type { Fetch } from "@/lib/sources/http";
import { contact, daysAgo, emptyWorld, NOW, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a contact HighLevel refuses once (not 'not found') is read again by the next check", async () => {
  const w = emptyWorld();
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();

  const later = new Date(NOW.getTime() + 60_000).toISOString();
  w.contacts.push(contact("zed", { firstName: "Zed", email: "zed@example.com", dateAdded: later, dateUpdated: later, lastActivity: later }));
  w.submissions.push({ id: "s-zed", contactId: "zed", formId: "f-contact", createdAt: later, others: { email: "zed@example.com" } });
  let refuse = true;
  const hlFetch: Fetch = async (input, init) => {
    const m = /^\/contacts\/([^/]+)\/notes$/.exec(new URL(String(input)).pathname);
    if (refuse && m?.[1] === "zed") return new Response(JSON.stringify({ statusCode: 422, message: "Unprocessable Entity" }), { status: 422, headers: { "content-type": "application/json" } });
    return s.fake.fetchFn(input, init);
  };
  s.deps.hl = highLevel(hlFetch, { token: "pit-test", locationId: "loc1" }, { minGapMs: 0, sleep: async () => {} });
  s.deps.now = () => new Date(NOW.getTime() + 20 * 60_000);
  const finish = async () => {
    for (let i = 0; i < 200; i++) if ((await runSlice(s.deps, 60_000)).status !== "running") return;
  };
  await startRun(db, "changes", null);
  await finish();
  expect(await db.query("select gone_at from spiral.highlevel_contacts where contact_id = 'zed'")).toEqual([{ gone_at: null }]);

  // HighLevel answers again: the next check brings Zed over.
  refuse = false;
  w.contacts.at(-1)!.dateUpdated = new Date(NOW.getTime() + 25 * 60_000).toISOString();
  await db.query("update spiral.highlevel_runs set started_at = started_at - interval '11 minutes'");
  s.deps.now = () => new Date(NOW.getTime() + 40 * 60_000);
  await startRun(db, "changes", null);
  await finish();
  expect(await db.query("select count(*)::int as n from spiral.people where email = 'zed@example.com'")).toEqual([{ n: 1 }]);
});

it("an opt-out HighLevel lifts while the number changes comes off the old number", async () => {
  const w = emptyWorld();
  w.contacts.push(
    contact("amy", { firstName: "Amy", email: "amy@example.com", phone: "+16465550123", dndSettings: { SMS: { status: "active", message: "Updated by 'STOP' keyword" } }, lastActivity: daysAgo(3) }),
  );
  w.submissions.push({ id: "s-amy", contactId: "amy", formId: "f-contact", createdAt: daysAgo(3), others: { email: "amy@example.com" } });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select address from spiral.suppressions where channel = 'sms'")).toEqual([{ address: "+16465550123" }]);

  // In HighLevel: a new number, and texts allowed again (she asked).
  const later = new Date(NOW.getTime() + 60_000).toISOString();
  w.contacts[0].phone = "+16465550999";
  w.contacts[0].dndSettings = { SMS: { status: "inactive" } };
  w.contacts[0].dateUpdated = later;
  s.deps.now = () => new Date(NOW.getTime() + 20 * 60_000);
  await startRun(db, "changes", null);
  await s.runToEnd();
  expect(await db.query("select address from spiral.suppressions where channel = 'sms'")).toEqual([]);
});
