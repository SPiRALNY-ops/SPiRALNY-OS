/**
 * Round 4 stopped saveContacts re-adding an opt-out HighLevel already had at the same address (so a
 * lift by Marcel sticks). But a contact who texts STOP to HighLevel's number again after that lift
 * changes nothing Spiral OS compares: HighLevel's SMS DND was "active" before and is "active" now.
 * The STOP text itself is copied into the conversation but never read as an opt-out (the import only
 * uses it to leave it out of the facts). Spiral OS keeps texting someone who said STOP.
 * Now: a STOP seen in a change check opts them out of texts, unless a START or a lift by the team came after it.
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { setOptOut } from "@/lib/leads/messaging";
import { contact, daysAgo, emptyWorld, msg, NOW, OWNER, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a STOP texted to HighLevel after Marcel lifted the imported opt-out stops texts again", async () => {
  const w = emptyWorld();
  w.contacts.push(
    contact("amy", { firstName: "Amy", email: "amy@example.com", phone: "+16465550123", dndSettings: { SMS: { status: "active", message: "Updated by 'STOP' keyword" } }, lastActivity: daysAgo(3) }),
  );
  w.submissions.push({ id: "s-amy", contactId: "amy", formId: "f-contact", createdAt: daysAgo(3), others: { email: "amy@example.com" } });
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select reason from spiral.suppressions where channel = 'sms' and address = '+16465550123'")).toEqual([{ reason: "imported" }]);

  // Amy asks to get texts again; Marcel lifts it.
  const [{ id }] = await db.query<{ id: string }>("select id from spiral.people where email = 'amy@example.com'");
  expect(await setOptOut(db, OWNER, { id, channel: "sms", optedOut: false, theyAsked: true })).toEqual({ ok: true });

  // A few days later she texts STOP to HighLevel's number (it hasn't moved to Twilio yet). HighLevel's
  // DND for SMS stays "active", as it always was there. The lift is stamped by the database's own
  // clock, so the STOP is a minute after the real time, not after NOW (on a slow run that minute
  // could already be over, and the STOP would rightly count as older than the lift).
  const later = new Date(Math.max(NOW.getTime(), Date.now()) + 60_000).toISOString();
  w.messages.push(msg("m-amy-stop", "amy", { direction: "inbound", body: "STOP", dateAdded: later }));
  w.contacts[0].dateUpdated = later;
  w.contacts[0].dndSettings = { SMS: { status: "active", message: "Updated by 'STOP' keyword", code: "stop" } };
  s.deps.now = () => new Date(Date.parse(later) + 19 * 60_000);
  await startRun(db, "changes", null);
  await s.runToEnd();

  // The STOP is in her conversation...
  expect(await db.query("select body_text from spiral.messages where provider_id = 'm-amy-stop'")).toEqual([{ body_text: "STOP" }]);
  // ...and Spiral OS must not text her again.
  expect(await db.query("select 1 as blocked from spiral.suppressions where channel = 'sms' and address = '+16465550123'")).toEqual([{ blocked: 1 }]);
});

it("a STOP from before the team's lift, or one taken back with START, leaves texts on", async () => {
  const w = emptyWorld();
  w.contacts.push(
    contact("amy", { firstName: "Amy", email: "amy@example.com", phone: "+16465550123", dndSettings: { SMS: { status: "active", message: "Updated by 'STOP' keyword" } }, lastActivity: daysAgo(3) }),
    contact("bo", { firstName: "Bo", email: "bo@example.com", phone: "+16465550124", lastActivity: daysAgo(3) }),
  );
  w.submissions.push(
    { id: "s-amy", contactId: "amy", formId: "f-contact", createdAt: daysAgo(3), others: { email: "amy@example.com" } },
    { id: "s-bo", contactId: "bo", formId: "f-contact", createdAt: daysAgo(3), others: { email: "bo@example.com" } },
  );
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();

  // Amy's STOP (sent before Marcel lifted her opt-out, when she asked) only reaches Spiral OS afterwards.
  const before = new Date(NOW.getTime() - 30_000).toISOString();
  w.messages.push(msg("m-amy-stop", "amy", { direction: "inbound", body: "STOP", dateAdded: before }));
  const [{ id: amy }] = await db.query<{ id: string }>("select id from spiral.people where email = 'amy@example.com'");
  expect(await setOptOut(db, OWNER, { id: amy, channel: "sms", optedOut: false, theyAsked: true })).toEqual({ ok: true });
  // Bo texts STOP, then START.
  const later = (s: number) => new Date(NOW.getTime() + s * 1000).toISOString();
  w.messages.push(msg("m-bo-stop", "bo", { direction: "inbound", body: "STOP", dateAdded: later(60) }), msg("m-bo-start", "bo", { direction: "inbound", body: "START", dateAdded: later(90) }));
  for (const c of w.contacts) c.dateUpdated = later(90);
  s.deps.now = () => new Date(NOW.getTime() + 20 * 60_000);
  await startRun(db, "changes", null);
  await s.runToEnd();

  expect(await db.query("select count(*)::int as n from spiral.messages where provider_id in ('m-amy-stop', 'm-bo-stop', 'm-bo-start')")).toEqual([{ n: 3 }]);
  expect(await db.query("select address from spiral.suppressions where channel = 'sms'")).toEqual([]);
});
