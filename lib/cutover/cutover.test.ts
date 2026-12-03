/**
 * The cutover: Spiral NY's Zaps repointed to Spiral OS. Their fields read whatever the spelling,
 * the shared secret is checked, a contact is found or added with blanks filled, tags start their
 * automations once, and a Zapier retry does nothing twice.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { processEvents, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { LIBRARY } from "@/lib/automations/library";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { writeMarker } from "@/lib/sync/lease";
import { cutoverStages, type Signals } from "./status";
import { applyZapierContact, readZapierContact, secretMatches, stateOf } from "./zapier";

describe("the Zaps' fields", () => {
  it("reads HighLevel's field names in any spelling", () => {
    // What the Calendly → HighLevel Zap sent.
    expect(readZapierContact({ first_name: "Jane", last_name: "Roe", email: "Jane@Example.com ", phone: "+1 (646) 555-0134", tags: "100% benefits", lead: "true" })).toEqual({
      email: "jane@example.com",
      phone: "6465550134",
      fullName: "Jane Roe",
      licenseNumber: null,
      plan: null,
      state: null,
      tags: ["100% benefits"],
      notes: [],
    });
    // The WPForms programs: license, title (plan), address state, two tags.
    expect(
      readZapierContact({ firstName: "Sam", lastName: "Lee", Email: "sam@example.com", agent_license_number: "10401234567", "Agent Title": "Park Your License", state: "New York", tags: "park license, Park License,welcome" }),
    ).toMatchObject({ licenseNumber: "10401234567", plan: "Park Your License", state: "NY", tags: ["park license", "welcome"] });
    // The abandoned-leads sheet: a note and "how can we help you".
    expect(readZapierContact({ name: "A B", phone: "646.555.0101", notes: "Called twice", how_can_we_help_you: "Questions about fees" })).toMatchObject({ notes: ["Called twice", "Questions about fees"] });
    expect(readZapierContact({ name: "No contact" })).toEqual({ error: "A contact needs an email address or a US phone number." });
    expect(readZapierContact({ email: "not-an-email", phone: "123" })).toEqual({ error: "A contact needs an email address or a US phone number." });
    expect(readZapierContact({ name: "jane@example.com", email: "jane@example.com" })).toMatchObject({ fullName: null });
    expect([stateOf("GA"), stateOf("Georgia"), stateOf("N.Y."), stateOf("NJ"), stateOf(null)]).toEqual(["GA", "GA", "NY", null, null]);
  });

  it("checks the shared secret, from the header or a Bearer token", () => {
    const secret = "s".repeat(32);
    expect(secretMatches(new Headers({ "x-spiral-secret": secret }), secret)).toBe(true);
    expect(secretMatches(new Headers({ authorization: `Bearer ${secret}` }), secret)).toBe(true);
    expect(secretMatches(new Headers({ "x-spiral-secret": "s".repeat(31) }), secret)).toBe(false);
    expect(secretMatches(new Headers(), secret)).toBe(false);
    // A short secret never counts, so a misconfigured server refuses everything.
    expect(secretMatches(new Headers({ "x-spiral-secret": "short" }), "short")).toBe(false);
  });
});

describe("applying a contact", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });

  it("adds or finds the person, tags them once, keeps a note once, and starts what waits on the tag", async () => {
    await syncLibrary(db, LIBRARY);
    await setMode(db, "benefits_100", "test", null);
    const c = readZapierContact({ first_name: "Jane", last_name: "Roe", email: "jane@example.com", phone: "6465550134", tags: "100% benefits", notes: "Booked via Calendly" });
    if ("error" in c) throw new Error(c.error);
    const first = await applyZapierContact(db, c);
    expect(first).toMatchObject({ tagsAdded: ["100% benefits"], notesAdded: 1 });
    // Zapier retries: nothing twice.
    const again = await applyZapierContact(db, c);
    expect(again).toMatchObject({ tagsAdded: [], notesAdded: 0 });
    if ("error" in first) return;
    expect(await db.query("select full_name, origin, stage from spiral.people where id = $1", [first.personId])).toEqual([{ full_name: "Jane Roe", origin: "website", stage: "new" }]);
    const deps: EngineDeps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false };
    expect((await processEvents(deps)).started).toBe(1);
    expect(await db.query("select a.key from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id")).toEqual([{ key: "benefits_100" }]);
    // A name changed by hand stays; blanks are filled.
    await db.query("update spiral.people set full_name = 'Jane Q. Roe', edited_fields = array['full_name'] where id = $1", [first.personId]);
    const c2 = readZapierContact({ name: "J Roe", email: "JANE@example.com", agent_license_number: "10401234567", state: "NY" });
    if ("error" in c2) throw new Error(c2.error);
    await applyZapierContact(db, c2);
    expect(await db.query("select full_name, license_number, state from spiral.people where id = $1", [first.personId])).toEqual([
      { full_name: "Jane Q. Roe", license_number: "10401234567", state: "NY" },
    ]);
    expect(await db.query("select author_name, source from spiral.lead_notes")).toEqual([{ author_name: "Zapier", source: "zapier" }]);
    // A state the team cleared by hand stays cleared.
    await db.query("update spiral.people set state = null, edited_fields = array['full_name', 'state'] where id = $1", [first.personId]);
    const c3 = readZapierContact({ email: "jane@example.com", state: "Georgia" });
    if ("error" in c3) throw new Error(c3.error);
    await applyZapierContact(db, c3);
    expect(await db.query("select state from spiral.people where id = $1", [first.personId])).toEqual([{ state: null }]);
  });
});

import { catchUpMeetings, meetingsForCatchUp, runDue } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";

describe("going live with meeting reminders", () => {
  it("starts them for meetings booked before, for that automation only, once, with its own checks, never HighLevel's copy of a Google meeting", async () => {
    const db = await openPglite();
    await runMigrations(db, { local: true });
    await syncLibrary(db, LIBRARY);
    const [{ id: lead }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin) values ('jane@example.com', 'Jane Roe', 'website') returning id");
    const [{ id: agent }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin, kind) values ('sam@example.com', 'Sam Agent', 'website', 'agent') returning id");
    const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    for (const [p, ext, when] of [[lead, "g1", at(26)], [agent, "g2", at(30)], [lead, "g3", at(-5)]] as const)
      await db.query("insert into spiral.appointments (person_id, source, external_id, starts_at, status) values ($1, 'google', $2, $3, 'booked')", [p, ext, when]);
    // HighLevel's calendar mirrored Marcel's: its copy of g1 is the same meeting.
    await db.query("insert into spiral.appointments (person_id, source, external_id, starts_at, status) values ($1, 'highlevel', 'hl1', $2, 'booked')", [lead, at(26)]);
    expect(await meetingsForCatchUp(db, "appointment_reminders")).toBe(0); // Off
    expect(await catchUpMeetings(db, "appointment_reminders")).toEqual({ ok: false, error: "Switch it to Test or On first." });
    expect(await catchUpMeetings(db, "ce_coupon")).toMatchObject({ ok: false });
    await setMode(db, "appointment_reminders", "test", null);
    expect(await meetingsForCatchUp(db, "appointment_reminders")).toBe(2);
    // Another automation started by bookings, also live: it must not catch up too.
    const other = { key: "other_meetings", name: "Other", description: "", definition: { ...(LIBRARY.find((a) => a.key === "appointment_reminders")!.definition as object), oncePerPerson: false } };
    await syncLibrary(db, [other]);
    await setMode(db, "other_meetings", "on", null);
    expect(await catchUpMeetings(db, "appointment_reminders")).toEqual({ ok: true, queued: 2 });
    const deps: EngineDeps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false };
    expect((await processEvents(deps)).started).toBe(1); // the agent is skipped by its own check
    expect(await db.query("select a.key, r.person_id from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id")).toEqual([{ key: "appointment_reminders", person_id: lead }]);
    // Asking again doesn't start it twice for the same meeting.
    await catchUpMeetings(db, "appointment_reminders");
    expect((await processEvents(deps)).started).toBe(0);
    // On for real: the test run sent nothing, so the meeting gets its real run...
    await setMode(db, "appointment_reminders", "on", null);
    expect(await meetingsForCatchUp(db, "appointment_reminders")).toBe(2);
    expect(await catchUpMeetings(db, "appointment_reminders")).toEqual({ ok: true, queued: 2 });
    expect((await processEvents(deps)).started).toBe(1);
    await runDue(deps, { budgetMs: 0 });
    const sent = async () => (await db.query<{ n: number }>("select count(*)::int as n from spiral.messages where person_id = $1", [lead]))[0].n;
    const before = await sent();
    expect(before).toBeGreaterThan(0);
    // ...but Off and On again never sends that meeting's messages a second time.
    await setMode(db, "appointment_reminders", "off", null);
    await setMode(db, "appointment_reminders", "on", null);
    expect(await catchUpMeetings(db, "appointment_reminders")).toEqual({ ok: true, queued: 1 }); // only the agent's, which its check skips
    await processEvents(deps);
    await runDue(deps, { budgetMs: 0 });
    expect(await sent()).toBe(before);
  });

  it("never starts or carries on a run once its automation is switched, even mid-batch", async () => {
    const db = await openPglite();
    await runMigrations(db, { local: true });
    await syncLibrary(db, LIBRARY);
    await setMode(db, "signup_welcome", "on", null);
    const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage, plan) values ('Jane Doe', 'jd@example.com', 'website', 'new', '100%') returning id");
    await emit(db, { type: "form.submitted", personId: id, data: { formName: "Sign up", formKind: "signup", entryType: "complete", plan: "100%" }, at: new Date(Date.now() + 1000) });
    let switched = false;
    // Switched Off right after the batch read the automations, before the event is handled.
    const racing: Db = {
      ...db,
      kind: db.kind,
      query: (t, p) => db.query(t, p),
      exec: (q) => db.exec(q),
      close: () => db.close(),
      async transaction(fn) {
        if (!switched) {
          switched = true;
          await setMode(db, "signup_welcome", "off", null);
        }
        return db.transaction(fn);
      },
    };
    const deps: EngineDeps = { db: racing, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false };
    await processEvents(deps);
    expect(await db.query("select 1 from spiral.automation_runs")).toEqual([]);
    // A run already waiting when its automation went to Test ends instead of sending.
    await setMode(db, "signup_welcome", "on", null);
    await emit(db, { type: "form.submitted", personId: id, data: { formName: "Sign up", formKind: "signup", entryType: "complete", plan: "100%" }, at: new Date(Date.now() + 2000) });
    await processEvents({ ...deps, db });
    await db.query("update spiral.automations set mode = 'test' where key = 'signup_welcome'"); // as if switched between the claim and the step
    await runDue({ ...deps, db }, { budgetMs: 0 });
    expect(await db.query("select status, exit_reason from spiral.automation_runs")).toEqual([{ status: "canceled", exit_reason: "The automation changed mode." }]);
    expect(await db.query("select 1 from spiral.messages")).toEqual([]);
  });
});

describe("the switch-over checklist", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });
  const signals: Signals = {
    appUrl: null,
    mailbox: false,
    texts: false,
    calls: false,
    calendar: false,
    googleAccounts: false,
    wordpress: false,
    storage: null,
    zapier: false,
    modes: { email: "outbox", sms: "outbox" },
    production: false,
  };
  const changes = async () => (await cutoverStages(db, signals, { ticks: {}, lastHighLevelMarketing: null })).flatMap((s) => s.items).find((i) => i.id === "changes")!;

  it("HighLevel's changes count only a recent change check (the same one Bringing leads over shows)", async () => {
    expect(await changes()).toMatchObject({ done: false, note: "Starts once the leads are brought over." });
    await writeMarker(db, "highlevel_changes_since", new Date().toISOString());
    // The import itself isn't a change check.
    await db.query("insert into spiral.highlevel_runs (kind, status, finished_at) values ('import', 'done', now())");
    expect(await changes()).toMatchObject({ done: false, note: "No check has run yet." });
    await db.query("insert into spiral.highlevel_runs (kind, status, started_at, finished_at) values ('changes', 'done', now() - interval '2 hours', now() - interval '2 hours')");
    expect(await changes()).toMatchObject({ done: false, note: expect.stringContaining("over 30 minutes ago") });
    await db.query("insert into spiral.highlevel_runs (kind, status, finished_at) values ('changes', 'done', now() - interval '5 minutes')");
    expect(await changes()).toMatchObject({ done: true, note: expect.stringMatching(/^Last checked .*\.$/) });
  });

  it("says in words when the address isn't set", async () => {
    const own = (await cutoverStages(db, signals, { ticks: {}, lastHighLevelMarketing: null }))[0].items.find((i) => i.id === "own_address")!;
    expect(own.note).not.toContain("APP_URL");
  });
});
