/**
 * Leads on embedded Postgres: the 0010 backfill, person matching, every change the team can make
 * (and the history line it leaves), and the rules that keep syncs from undoing the team's work.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATA_VERSION_SQL } from "@/lib/analytics/index";
import { openPglite } from "@/lib/db/drivers";
import { listMigrations, MIGRATIONS_DIR, runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { findPerson, upsertPerson } from "@/lib/people";
import { normalizePlan, planCaseSql } from "@/lib/plans";
import { dayLabel, displayName, dueLabel, timeOfDay, unshout } from "./format";
import * as change from "./mutations";
import { readRecord } from "./queries";
import { AddTask, CreateLead, UpdateField } from "./schemas";

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const CLOCK = { today: "2026-12-02", tz: "America/New_York" };

let db: Db;
afterEach(async () => {
  await db?.close();
  db = undefined as unknown as Db;
});

const person = async (id: string) =>
  (
    await db.query<Record<string, unknown>>(
      "select stage, origin, plan, source, edited_fields, full_name, email, phone, removed_at, first_contacted_at from spiral.people where id = $1",
      [id],
    )
  )[0];
const events = async (id: string) =>
  (await db.query<{ kind: string; actor_id: string | null; data: Record<string, unknown> }>(
    "select kind, actor_id, data from spiral.lead_events where person_id = $1 order by id",
    [id],
  ));
const lead = (fields: Record<string, unknown>) =>
  CreateLead.parse({ fullName: "", email: "", phone: "", plan: "", state: "", source: "", note: "", assignedTo: "", ...fields });

describe("migration 0010", () => {
  it("backfills origin, plan and stage from form entries only, and never runs twice", async () => {
    // Migrate up to 0009 first, with data in it, as production is today.
    const dir = mkdtempSync(path.join(tmpdir(), "spiral-mig-"));
    try {
      for (const m of listMigrations().filter((m) => m.name < "0010")) cpSync(path.join(MIGRATIONS_DIR, m.name), path.join(dir, m.name));
      db = await openPglite();
      await runMigrations(db, { local: true, dir });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const [web] = await db.query<{ id: string }>(
      "insert into spiral.people (full_name, email, stage, source, first_seen_at) values ('Web Signed', 'w@x.com', 'signed', 'website', '2026-11-21T15:00:00Z') returning id",
    );
    const [half] = await db.query<{ id: string }>(
      "insert into spiral.people (full_name, email, stage, source) values ('Web Unfinished', 'h@x.com', 'new', 'website') returning id",
    );
    // Only on the lead sheet's SIGNED! tab: the sheet made them Signed.
    const [sheet] = await db.query<{ id: string }>(
      "insert into spiral.people (full_name, email, stage, source) values ('Sheet Only', 's@x.com', 'signed', 'lead_sheet') returning id",
    );
    await db.query(
      `insert into spiral.form_entries (gmail_message_id, entry_type, received_at, email, plan, person_id) values
        ('g1', 'abandoned', '2026-11-20T10:00:00Z', 'w@x.com', 'Park your License Agent Package', $1),
        ('g2', 'complete',  '2026-11-21T15:00:00Z', 'w@x.com', 'Platinum 100% Commission Package - $498.16', $1),
        ('g3', 'abandoned', '2026-11-22T10:00:00Z', 'h@x.com', 'Referral Licensed Agent Package', $2)`,
      [web.id, half.id],
    );

    const sql = readFileSync(path.join(MIGRATIONS_DIR, "0010_leads.sql"), "utf8");
    await db.exec(sql);
    expect(await person(web.id)).toMatchObject({ origin: "website", plan: "100%", stage: "signed" });
    expect(await person(half.id)).toMatchObject({ origin: "website", plan: "Referral", stage: "new" });
    expect(await person(sheet.id)).toMatchObject({ origin: "lead_sheet", plan: null, stage: "new" });
    const [{ changed }] = await db.query<{ changed: string }>("select stage_changed_at::text as changed from spiral.people where id = $1", [web.id]);
    expect(changed).toMatch(/^2026-11-21 15:00:00/); // the day they signed

    // The team works the board; re-running the file must not undo it.
    await db.query("update spiral.people set stage = 'thinking', origin = 'manual' where id = $1", [half.id]);
    await db.exec(sql);
    expect(await person(half.id)).toMatchObject({ origin: "manual", stage: "thinking" });
  });

  it("uses the same plan rule in SQL as in TypeScript", async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    const samples = [
      "Platinum 100% Commission Package - $498.16",
      "Gold 90% Commission Package - $100",
      "Referral Licensed Agent Package",
      "Park your License Agent Package",
      "100% Plan",
      "0.9",
      "1",
      "Premium 90%",
      "Platinum No Commission Splits - $498.16",
      "Premium Package",
      "Referral Licensed Agent Package & Park your License Agent Package",
      "Unknown",
      "",
    ];
    for (const s of samples) {
      const [row] = await db.query<{ plan: string | null }>(`select ${planCaseSql("v")} as plan from (select $1::text as v) x`, [s]);
      expect([s, row.plan]).toEqual([s, normalizePlan(s)]);
    }
    expect(normalizePlan("Gold 90% Commission Package - $100")).toBe("90%"); // the price never wins
    // The no-splits page names its 100% plan only by the package.
    expect(normalizePlan("Platinum No Commission Splits - $498.16")).toBe("100%");
    // The newest backfill carries today's rule.
    const migration = readFileSync(path.join(MIGRATIONS_DIR, "0021_plan_names.sql"), "utf8").replace(/\s+/g, " ");
    expect(migration).toContain(planCaseSql("e.plan").replace(/\s+/g, " "));
  });
});

describe("people", () => {
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });
  const input = (over: Partial<Parameters<typeof upsertPerson>[1]>) => ({
    fullName: null,
    email: null,
    phone: null,
    licenseNumber: null,
    seenAt: new Date("2026-12-01T15:00:00Z"),
    signed: false,
    origin: "website" as const,
    ...over,
  });

  it("matches a returning person by email, else by a phone with no email yet", async () => {
    const phoneOnly = await upsertPerson(db, input({ phone: "7185550142", fullName: "Pat" }));
    const sameLater = await upsertPerson(db, input({ phone: "7185550142", email: "Pat@Example.com" }));
    expect(sameLater).toBe(phoneOnly);
    expect(await person(phoneOnly!)).toMatchObject({ email: "pat@example.com", phone: "7185550142", full_name: "Pat" });
    // A different email on the same phone is a different person (a shared office line).
    const other = await upsertPerson(db, input({ phone: "7185550142", email: "lee@example.com" }));
    expect(other).not.toBe(phoneOnly);
    expect(await findPerson(db, { email: "PAT@example.com", phone: null })).toMatchObject({ id: phoneOnly });
  });

  it("moves a card to Signed after a sign-up (even after a hand move) and the sheet never moves cards", async () => {
    const id = (await upsertPerson(db, input({ email: "a@x.com", plan: "Referral" })))!;
    await change.moveStage(db, ME, { id, from: "new", to: "not_interested" });
    await upsertPerson(db, input({ email: "a@x.com", signed: true, origin: "lead_sheet", setStage: false }));
    expect(await person(id)).toMatchObject({ stage: "not_interested", plan: "Referral" });
    await upsertPerson(db, input({ email: "a@x.com", signed: true, plan: "100%" }));
    expect(await person(id)).toMatchObject({ stage: "signed", plan: "100%" });
    expect((await events(id)).at(-1)).toMatchObject({ kind: "stage", actor_id: null, data: { from: "not_interested", to: "signed", reason: "signed_up" } });
  });

  it("brings a sheet-only person onto the board when they fill a form", async () => {
    const id = (await upsertPerson(db, input({ email: "s@x.com", signed: true, origin: "lead_sheet", setStage: false })))!;
    expect(await person(id)).toMatchObject({ origin: "lead_sheet", stage: "new" });
    await upsertPerson(db, input({ email: "s@x.com", plan: "90%" }));
    expect(await person(id)).toMatchObject({ origin: "website", stage: "new", plan: "90%" });
    expect(await events(id)).toEqual([expect.objectContaining({ kind: "created", actor_id: null, data: { via: "website" } })]);
  });

  it("never overwrites what the team changed by hand", async () => {
    const id = (await upsertPerson(db, input({ email: "b@x.com", plan: "90%", fullName: "Typo Nmae" })))!;
    await change.updateField(db, ME, UpdateField.parse({ id, field: "plan", value: "Referral" }));
    await change.updateField(db, ME, UpdateField.parse({ id, field: "full_name", value: "" }));
    await upsertPerson(db, input({ email: "b@x.com", signed: true, plan: "100%", fullName: "Form Name" }));
    expect(await person(id)).toMatchObject({ plan: "Referral", full_name: null, stage: "signed" });
  });
});

describe("changes in Leads", () => {
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'me@spiralny.com', 'Mia', 'team'), ($2, 'sam@spiralny.com', 'Sam', 'team')", [ME, SAM]);
  });

  it("adds a lead by hand, and spots duplicates, removed leads and sheet-only people", async () => {
    const made = await change.createLead(db, ME, lead({ fullName: "Ana Ruiz", phone: "(718) 555-0101", plan: "90%", source: "referral", note: "Met at the open house" }));
    expect(made).toMatchObject({ ok: true });
    const id = (made as { id: string }).id;
    expect(await person(id)).toMatchObject({ origin: "manual", stage: "new", plan: "90%", source: "referral", phone: "7185550101" });
    expect((await person(id)).edited_fields).toEqual(["plan", "source"]);
    expect((await events(id)).map((e) => e.kind)).toEqual(["created", "note"]);

    expect(await change.createLead(db, ME, lead({ fullName: "Ana again", phone: "718-555-0101" }))).toMatchObject({ ok: false, code: "exists", id });
    await change.removeLead(db, ME, { id });
    expect(await change.createLead(db, ME, lead({ phone: "7185550101" }))).toMatchObject({ ok: false, code: "removed", id });
    await change.restoreLead(db, ME, { id });
    expect((await events(id)).map((e) => e.kind)).toEqual(["created", "note", "removed", "restored"]);

    const sheet = (await upsertPerson(db, { fullName: "Old Sheet", email: "old@x.com", phone: null, licenseNumber: null, seenAt: new Date("2026-08-01"), signed: false, origin: "lead_sheet", setStage: false }))!;
    expect(await change.createLead(db, ME, lead({ email: "OLD@x.com", state: "GA" }))).toMatchObject({ ok: true, id: sheet });
    expect(await person(sheet)).toMatchObject({ origin: "manual", full_name: "Old Sheet", stage: "new" });
  });

  it("refuses a lead with no way to reach them", () => {
    expect(CreateLead.safeParse({ fullName: "No Contact", email: "", phone: "" }).success).toBe(false);
    expect(CreateLead.safeParse({ fullName: "Bad Email", email: "not-an-email" }).success).toBe(false);
  });

  it("moves cards and says who moved one first", async () => {
    const { id } = (await change.createLead(db, ME, lead({ fullName: "Bo", email: "bo@x.com" }))) as { id: string };
    expect(await change.moveStage(db, SAM, { id, from: "new", to: "thinking" })).toEqual({ ok: true });
    // Mia still sees Bo in New and drags the card: Sam got there first.
    expect(await change.moveStage(db, ME, { id, from: "new", to: "contacted" })).toMatchObject({
      ok: false,
      error: "Sam moved this lead to Thinking it over a moment ago.",
    });
    expect(await person(id)).toMatchObject({ stage: "thinking" });
  });

  it("logs a call and moves a new lead to Contacted", async () => {
    const { id } = (await change.createLead(db, ME, lead({ fullName: "Cy", email: "cy@x.com" }))) as { id: string };
    await change.logContact(db, ME, { id, channel: "call", outcome: "no_answer" });
    const p = await person(id);
    expect(p.stage).toBe("contacted");
    expect(p.first_contacted_at).not.toBeNull();
    await change.logContact(db, ME, { id, channel: "text", outcome: "sent" });
    expect((await events(id)).map((e) => e.kind)).toEqual(["created", "contact", "stage", "contact"]);
  });

  it("keeps emails unique and tells Analytics when a source changes", async () => {
    const a = ((await change.createLead(db, ME, lead({ fullName: "A", email: "a@x.com" }))) as { id: string }).id;
    const b = ((await change.createLead(db, ME, lead({ fullName: "B", phone: "7185550199" }))) as { id: string }).id;
    expect(await change.updateField(db, ME, UpdateField.parse({ id: b, field: "email", value: "A@x.com" }))).toMatchObject({ ok: false, code: "exists", id: a });
    expect(await change.updateField(db, ME, UpdateField.parse({ id: a, field: "email", value: "" }))).toMatchObject({ ok: false });

    const version = async () => (await db.query<{ v: string }>(DATA_VERSION_SQL))[0].v;
    const before = await version();
    await change.updateField(db, ME, UpdateField.parse({ id: a, field: "state", value: "NY" }));
    expect(await version()).toBe(before); // the state isn't in Analytics
    await change.updateField(db, ME, UpdateField.parse({ id: a, field: "source", value: "google" }));
    expect(await version()).not.toBe(before);
  });

  it("runs tasks, notes and assignment, each with a history line", async () => {
    const { id } = (await change.createLead(db, ME, lead({ fullName: "Di", email: "di@x.com" }))) as { id: string };
    await change.addTask(db, ME, { id, title: "Call back", dueOn: "2026-12-01", assignedTo: SAM });
    await change.addNote(db, ME, { id, body: "Asked about the 90% plan" });
    await change.assign(db, ME, { id, userId: SAM });
    expect(await change.assign(db, ME, { id, userId: "33333333-3333-4333-8333-333333333333" })).toMatchObject({ ok: false });

    const rec = (await readRecord(db, id, ME, CLOCK))!;
    expect(rec.card.assigned).toEqual({ id: SAM, name: "Sam" });
    expect(rec.card.nextTask).toMatchObject({ title: "Call back", due: "overdue", label: "Overdue since yesterday" });
    expect(rec.notes).toEqual([expect.objectContaining({ body: "Asked about the 90% plan", author: "You", mine: true })]);

    const [task] = rec.tasks;
    await change.completeTask(db, SAM, { taskId: task.id });
    await change.completeTask(db, SAM, { taskId: task.id }); // twice: no second history line
    // Only the author can change a note.
    expect(await change.editNote(db, SAM, { noteId: rec.notes[0].id, body: "Changed" })).toMatchObject({ ok: false });
    await change.editNote(db, ME, { noteId: rec.notes[0].id, body: "Asked about the 100% plan" });

    const after = (await readRecord(db, id, ME, CLOCK))!;
    expect(after.tasks[0].done?.by).toBe("Sam");
    expect(after.history.map((h) => `${h.actor} ${h.text}`)).toEqual([
      "You edited a note",
      "Sam finished a task: Call back",
      "You assigned them to Sam",
      "You added a note",
      "You added a task: Call back",
      "You added this lead",
    ]);
  });

  it("keeps a task's time of day, and a time already past today is overdue", async () => {
    const { id } = (await change.createLead(db, ME, lead({ fullName: "Ty", email: "ty@x.com" }))) as { id: string };
    // Noon on 2026-12-02 in New York.
    const noon = { ...CLOCK, now: new Date("2026-12-02T17:00:00Z") };
    await change.addTask(db, ME, { id, title: "Call at four", dueOn: "2026-12-03", dueTime: "16:00", assignedTo: null });
    const rec = (await readRecord(db, id, ME, noon))!;
    expect(rec.tasks[0]).toMatchObject({ dueTime: "16:00", due: "later", dueLabel: "Due tomorrow, 4:00 PM" });
    await change.addTask(db, ME, { id, title: "This morning", dueOn: "2026-12-02", dueTime: "09:00", assignedTo: null });
    const again = (await readRecord(db, id, ME, noon))!;
    expect(again.card.nextTask).toMatchObject({ title: "This morning", dueTime: "09:00", due: "overdue", label: "Overdue since 9:00 AM" });
    // A time needs a day.
    expect(AddTask.safeParse({ id, title: "x", dueTime: "16:00" }).success).toBe(false);
    expect(dueLabel("2026-12-02", "2026-12-02", "16:00", "15:59")).toBe("Due today, 4:00 PM");
    expect(timeOfDay("00:30")).toBe("12:30 AM");
  });

  it("shows form entries and removed leads in the record", async () => {
    const id = (await upsertPerson(db, { fullName: "Eve", email: "eve@x.com", phone: null, licenseNumber: null, seenAt: new Date("2026-11-30T14:00:00Z"), signed: true, plan: "100%", origin: "website" }))!;
    await db.query(
      `insert into spiral.form_entries (gmail_message_id, form_name, entry_type, received_at, email, plan, amount_cents, person_id)
       values ('g9', '100% commission', 'complete', '2026-11-30T14:00:00Z', 'eve@x.com', '100% Plan', 49816, $1)`,
      [id],
    );
    const rec = (await readRecord(db, id, ME, CLOCK))!;
    expect(rec.history[0]).toMatchObject({ actor: "They", from: "Website form", text: "signed up through the 100% commission form (100% Plan) and paid $498.16" });
    expect(rec.history[0].when).toMatch(/^Mon, Nov 30, 9:00 AM$/);
    await change.removeLead(db, ME, { id });
    expect((await readRecord(db, id, ME, CLOCK))?.status).toBe("removed");
  });

  it("reads WPForms' repeated unfinished saves as one try", async () => {
    const id = (await upsertPerson(db, { fullName: "Fay", email: "fay@x.com", phone: null, licenseNumber: null, seenAt: new Date("2026-11-25T16:00:00Z"), signed: false, origin: "website" }))!;
    await db.query(
      `insert into spiral.form_entries (gmail_message_id, form_name, entry_type, received_at, email, person_id) values
        ('a1', 'Commission Form', 'abandoned', '2026-11-25T16:00:00Z', 'fay@x.com', $1),
        ('a2', 'Commission Form', 'abandoned', '2026-11-25T16:03:00Z', 'fay@x.com', $1),
        ('a3', 'Commission Form', 'abandoned', '2026-11-25T16:04:00Z', 'fay@x.com', $1),
        ('a4', 'Commission Form', 'abandoned', '2026-11-28T16:00:00Z', 'fay@x.com', $1)`,
      [id],
    );
    const rec = (await readRecord(db, id, ME, CLOCK))!;
    expect(rec.history.map((h) => `${h.actor} ${h.text}`)).toEqual([
      "They started the Commission Form but didn't finish",
      "They started the Commission Form 3 times but didn't finish",
    ]);
  });
});

describe("dates", () => {
  it("are New York calendar days", () => {
    expect(dayLabel("2026-12-02", "2026-12-02")).toBe("Today");
    expect(dayLabel("2026-12-03", "2026-12-02")).toBe("Tomorrow");
    expect(dayLabel("2026-11-28", "2026-12-02")).toBe("Sat, Nov 28");
    expect(dayLabel("2026-10-01", "2026-12-02")).toBe("Oct 1");
    expect(dayLabel("2025-12-30", "2026-01-02")).toBe("Dec 30, 2025");
    expect(dueLabel("2026-12-02", "2026-12-02")).toBe("Due today");
    expect(dueLabel(null, "2026-12-02")).toBe("No due date");
  });
});

describe("names", () => {
  it("shows a name typed all in capitals in title case, and leaves the rest as written", () => {
    expect(unshout("JENNIFER OHLSSON")).toBe("Jennifer Ohlsson");
    expect(unshout("MARY-ANN O'NEIL")).toBe("Mary-Ann O'Neil");
    expect(unshout("JOSÉ ÁLVAREZ")).toBe("José Álvarez");
    expect(unshout("JD SMITH")).toBe("JD Smith"); // initials stay
    expect(unshout("McDonald")).toBe("McDonald");
    expect(unshout("jane doe")).toBe("jane doe");
    expect(displayName({ full_name: "DANIEL LOZINSKY", email: null, phone: null })).toBe("Daniel Lozinsky");
  });
});
