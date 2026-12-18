/**
 * Automations: the definition and its checks, waits across daylight-saving changes, what an email
 * looks like, and the runner on embedded Postgres with a clock the tests move: what starts a run
 * (and what never does: imports, old events, the automation's own steps, chains past three), what
 * stops one (as it happens and right before a send), appointments that move or are canceled,
 * Test mode, one welcome per person, late sends skipped, retries, and the events the rest of
 * Spiral OS writes.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { moveStage, logContact, removeLead } from "@/lib/leads/mutations";
import { receiveSms } from "@/lib/messaging/inbound";
import { suppress } from "@/lib/messaging/outbox";
import { upsertPerson } from "@/lib/people";
import { writeMarker } from "@/lib/sync/lease";
import { bodyToHtml, bodyToText, composeEmail, fill, onboardingLink } from "./compose";
import { compile, type Definition } from "./definition";
import { appointmentOffset, checkDefinition, duration, processEvents, runDue, setMode, stopRunByHand, syncLibrary, waitUntil, type EngineDeps } from "./engine";
import { emit, matches, MAX_DEPTH } from "./events";
import { LIBRARY } from "./library";
import { describeBlanks, emailPreviewHtml, parts, previewSteps } from "./preview";
import { evaluate, eventExit, type LeadState } from "./state";

const TZ = "America/New_York";
const ME = "11111111-1111-4111-8111-111111111111";
const KEY = Buffer.alloc(32, 7);

// ---------------------------------------------------------------------------------------------

describe("definitions", () => {
  it("every automation in the library is valid, starts Off, and syncs once", async () => {
    for (const a of LIBRARY) expect(checkDefinition(a.definition), a.key).toMatchObject({ ok: true });
    const db = await openPglite();
    await runMigrations(db, { local: true });
    expect(await syncLibrary(db, LIBRARY)).toEqual({ created: LIBRARY.length, published: LIBRARY.length });
    expect(await syncLibrary(db, LIBRARY)).toEqual({ created: 0, published: 0 });
    const changed = LIBRARY.map((a) => (a.key === "ce_coupon" ? { ...a, definition: { ...(a.definition as Definition), oncePerPerson: false } } : a));
    expect(await syncLibrary(db, changed)).toEqual({ created: 0, published: 1 });
    expect(await db.query("select distinct mode from spiral.automations")).toEqual([{ mode: "off" }]);
    expect(await db.query("select number from spiral.automation_versions v join spiral.automations a on a.id = v.automation_id where a.key = 'ce_coupon' order by number")).toEqual([
      { number: 1 },
      { number: 2 },
    ]);
    await db.close();
  });

  it("refuses what an automation can't do", () => {
    const base = { trigger: { event: "tag.added" }, steps: [{ id: "a", type: "email", subject: "Hi", body: "Hi {{first_name|there}}", maxLateMinutes: 60 }] };
    expect(checkDefinition(base)).toMatchObject({ ok: true });
    expect(checkDefinition({ ...base, steps: [...base.steps, { ...base.steps[0] }] })).toMatchObject({ ok: false, error: "Step 2 (Email): two steps share the name “a”." });
    expect(checkDefinition({ ...base, steps: [{ ...base.steps[0], body: "Hi {{my_name}}" }] })).toMatchObject({ ok: false, error: expect.stringContaining("{{my_name}}") });
    expect(checkDefinition({ ...base, steps: [{ ...base.steps[0], body: "Hi {{frist_name}}" }] })).toMatchObject({ ok: false, error: expect.stringContaining("{{frist_name}}") });
    expect(checkDefinition({ ...base, steps: [{ ...base.steps[0], body: "At {{appointment_time}}" }] })).toMatchObject({ ok: false, error: "Step 1 (Email): meeting details only work when a meeting starts the automation." });
    expect(checkDefinition({ ...base, steps: [{ ...base.steps[0], body: "{{form_name}}" }] })).toMatchObject({ ok: false, error: expect.stringContaining("form's name and page") });
    expect(checkDefinition({ ...base, steps: [{ ...base.steps[0], body: "[Back]({{form_page|https://spiralny.com/}})" }] })).toMatchObject({ ok: false, error: expect.stringContaining("form's name and page") });
    expect(checkDefinition({ ...base, steps: [{ id: "w", type: "before_appointment", minutes: 60 }] })).toMatchObject({ ok: false, error: "Step 1 (Wait for the meeting): only an automation started by a meeting can wait for one." });
    expect(checkDefinition({ ...base, steps: [{ id: "w", type: "wait" }] })).toMatchObject({ ok: false, error: "Step 1 (Wait): say how long to wait, or until what time." });
    expect(checkDefinition({ ...base, steps: [{ ...base.steps[0], subject: " " }] })).toMatchObject({ ok: false, error: "Step 1 (Email): the subject is empty." });
    expect(checkDefinition({ ...base, steps: [{ id: "i", type: "if", when: { hasEmail: true }, then: [{ id: "t", type: "text", body: "", maxLateMinutes: 60, quietHours: "defer" }] }] })).toMatchObject({
      ok: false,
      error: "Step 2 (Text, under “Yes”): the text is empty.",
    });
    expect(checkDefinition({ ...base, steps: [] })).toMatchObject({ ok: false, error: "Add at least one step." });
    expect(checkDefinition({ ...base, trigger: { event: "nope" } })).toMatchObject({ ok: false });
  });

  it("compiles if/else into jumps", () => {
    const p = compile([
      { id: "a", type: "add_tag", tag: "x" },
      { id: "b", type: "if", when: { hasEmail: true }, then: [{ id: "c", type: "add_tag", tag: "y" }], else: [{ id: "d", type: "add_tag", tag: "z" }] },
      { id: "e", type: "if", when: { hasPhone: true }, then: [{ id: "f", type: "end" }] },
      { id: "g", type: "add_tag", tag: "w" },
    ]);
    expect(p.map((i) => (i.op === "step" ? i.step.id : i.op === "branch" ? `branch→${i.elseAt}` : i.op === "jump" ? `jump→${i.to}` : "end"))).toEqual([
      "a",
      "branch→4",
      "c",
      "jump→5",
      "d",
      "branch→7",
      "end",
      "g",
    ]);
  });

  it("waits keep New York's clock time across a clock change, and land on a time of day", () => {
    // Saturday Oct 31, 2026, 10:00 AM EDT; clocks go back Sunday Nov 1.
    const sat = new Date("2026-10-31T14:00:00Z");
    expect(waitUntil({ id: "w", type: "wait", days: 2 }, sat, TZ).toISOString()).toBe("2026-11-02T15:00:00.000Z"); // still 10:00 AM, now EST
    expect(waitUntil({ id: "w", type: "wait", hours: 48 }, sat, TZ).toISOString()).toBe("2026-11-02T14:00:00.000Z"); // 48 real hours: 9:00 AM EST
    expect(waitUntil({ id: "w", type: "wait", minutes: 30 }, sat, TZ).toISOString()).toBe("2026-10-31T14:30:00.000Z");
    expect(waitUntil({ id: "w", type: "wait", at: "09:00" }, sat, TZ).toISOString()).toBe("2026-11-01T14:00:00.000Z"); // 9 AM has passed: tomorrow, EST
    expect(waitUntil({ id: "w", type: "wait", at: "11:30" }, sat, TZ).toISOString()).toBe("2026-10-31T15:30:00.000Z"); // later today
    expect(waitUntil({ id: "w", type: "wait", days: 2, at: "10:00" }, sat, TZ).toISOString()).toBe("2026-11-02T15:00:00.000Z");
    // Spring forward: Saturday Mar 7, 2027, 2:30 AM doesn't exist on Sunday; lands after the jump.
    expect(waitUntil({ id: "w", type: "wait", days: 1 }, new Date("2027-03-13T07:30:00Z"), TZ).toISOString()).toBe("2027-03-14T07:30:00.000Z");
    expect(duration(5)).toBe("5 minutes");
    expect(duration(1500)).toBe("1 day and 1 hour");
    expect(appointmentOffset(60)).toBe("1 hour before the appointment");
    expect(appointmentOffset(-1440)).toBe("1 day after the appointment");
    expect(appointmentOffset(0)).toBe("the start of the appointment");
  });
});

describe("what a lead receives", () => {
  const lead: LeadState = {
    id: "p",
    full_name: "Jane Doe",
    email: "jane@example.com",
    phone: "9175550100",
    stage: "new",
    kind: "lead",
    plan: "100%",
    license_number: null,
    origin: "website",
    removed_at: null,
    assigned_to: null,
    last_contacted_at: null,
    tags: new Set(["vip"]),
  };

  it("fills the lead's fields and the run's own, with fallbacks", () => {
    const values = { appointment_date: "Thursday, December 3", appointment_time: "12:30 PM EST", appointment_place: null, form_name: null, onboarding_link: null };
    expect(fill("Hi {{first_name|there}}, see you {{appointment_date}} at {{appointment_time}}: {{appointment_place|link to follow}}", lead, values)).toEqual({
      ok: true,
      text: "Hi Jane, see you Thursday, December 3 at 12:30 PM EST: link to follow",
    });
    expect(fill("Hi {{contact.first_name}}", lead, values)).toEqual({ ok: true, text: "Hi Jane" });
    expect(fill("At {{appointment_place}}", lead, values)).toEqual({ ok: false, error: "{{appointment_place}} has nothing to fill it for this lead." });
    expect(fill("Hi {{first_name}}", { ...lead, full_name: null }, values)).toMatchObject({ ok: false });
    const sign = (slug: string) => `signed-for-${slug}`;
    expect(onboardingLink("https://os.spiralny.com/", "Park Your License", sign)).toBe("https://os.spiralny.com/f/welcome-park-license?t=signed-for-welcome-park-license");
    expect(onboardingLink("https://os.spiralny.com", "Referral", sign)).toBe("https://os.spiralny.com/f/welcome-referral?t=signed-for-welcome-referral");
    expect(onboardingLink("https://os.spiralny.com", "100%", sign)).toBe("https://os.spiralny.com/f/welcome?t=signed-for-welcome");
    expect(onboardingLink(null, "100%", sign)).toBeNull();
    // No way to sign a link (no APP_ENCRYPTION_KEY): no link, so the email isn't sent with a dead one.
    expect(onboardingLink("https://os.spiralny.com", "100%")).toBeNull();
  });

  it("writes buttons and links, and a plain-text version with the addresses", () => {
    const body = "Hi there\n\n[Create Your Account](https://os.spiralny.com/f/welcome)\n\nRead [our guide](https://spiralny.com/guide) or email [support](mailto:support@spiralny.com).";
    const html = bodyToHtml(body);
    expect(html).toContain('<a href="https://os.spiralny.com/f/welcome" style="display:inline-block;background:#252526');
    expect(html).toContain('<a href="https://spiralny.com/guide" style="color:#252526">our guide</a>');
    expect(html).not.toContain("[our guide]");
    // The words either side of a link keep their spaces.
    expect(html).toContain('Read <a href="https://spiralny.com/guide" style="color:#252526">our guide</a> or email <a href="mailto:support@spiralny.com"');
    expect(bodyToHtml("Manhattan. [Save your seat](https://spiralny.com/e) today")).toContain('Manhattan. <a href="https://spiralny.com/e" style="color:#252526">Save your seat</a> today');
    expect(bodyToText(body)).toBe("Hi there\n\nCreate Your Account: https://os.spiralny.com/f/welcome\n\nRead our guide: https://spiralny.com/guide or email support.");
    expect(bodyToHtml("<script>x</script>")).not.toContain("<script>");
    const email = composeEmail({ subject: "Welcome, {{first_name}}", body }, lead, {}, { unsubscribeUrl: "https://os.spiralny.com/u/t", companyAddress: "575 Fifth Ave, New York, NY 10017", logoUrl: null });
    expect(email).toMatchObject({ ok: true, email: { subject: "Welcome, Jane" } });
    if (email.ok) {
      expect(email.email.html).toContain("575 Fifth Ave, New York, NY 10017");
      expect(email.email.html).toContain("https://os.spiralny.com/u/t");
      expect(email.email.text).toContain("Unsubscribe: https://os.spiralny.com/u/t");
    }
  });

  it("previews every email, text and alert with labelled blanks, never a made-up lead", () => {
    expect(parts("Hi {{first_name|there}}, it's {{ contact.firstname }}.")).toEqual(["Hi ", { field: "first name" }, ", it's ", { field: "first name" }, "."]);
    const blanks: Parameters<typeof describeBlanks>[0] = [];
    const html = emailPreviewHtml("Hi {{first_name|there}},\n\n[Finish your sign-up]({{onboarding_link}})\n\nSee you {{appointment_date}}{{last_name|}}.", blanks, "575 Fifth Ave");
    expect(html).toContain('<a href="#" style="display:inline-block;background:#252526');
    expect(html).toMatch(/border:1px dashed #666666[^>]*>first name<\/span>/);
    expect(html).not.toMatch(/\{\{|\u2063|blank\.invalid/);
    expect(html).toContain("575 Fifth Ave");
    expect(html).not.toContain("Postal address");
    // No postal address in Settings yet: its place in the footer is a labelled blank, never quietly left out.
    const bare = emailPreviewHtml("Hi", [], " ");
    expect(bare).toMatch(/border:1px dashed #666666[^>]*>Postal address: add it in Settings, Sending<\/span><br>You're getting this/);
    expect(bare).not.toMatch(/\u2063/);
    expect(describeBlanks(blanks)).toBe(
      "first name (“there” if it isn't known), their Welcome form link (not sent without it), meeting day (not sent without it) and last name (left out if it isn't known)",
    );
    // The library's steps, inside branches too: every send step has its preview.
    for (const a of LIBRARY) {
      const d = a.definition as Definition;
      const previews = previewSteps(d.steps, "");
      const sends = JSON.stringify(d.steps).match(/"type":"(email|text|alert)"/g) ?? [];
      expect(Object.keys(previews), a.key).toHaveLength(sends.length);
      for (const p of Object.values(previews)) expect(JSON.stringify(p)).not.toContain("{{");
    }
  });

  it("checks conditions and reads which events stop a run", () => {
    expect(evaluate({ all: [{ hasTag: "VIP" }, { planIs: ["100%"] }, { not: { hasLicense: true } }] }, lead, {})).toBe(true);
    expect(evaluate({ any: [{ stageIs: ["signed"] }, { kindIs: "agent" }] }, lead, {})).toBe(false);
    expect(evaluate({ contextIs: { key: "formKind", equals: ["signup", "contact"] } }, lead, { formKind: "Contact" })).toBe(true);
    expect(matches({ tag: "100% Benefits" }, { tag: "100% benefits" })).toBe(true);
    expect(matches({ entryType: "abandoned" }, { entryType: "complete" })).toBe(false);
    expect(matches({}, { tag: "x" })).toBe(false);
    const run = { id: "r", started_at: "2026-12-01T00:00:00Z", context: { stageAtStart: "thinking" } };
    const ev = (type: string, data = {}, extra = {}) => ({ id: 1, type, person_id: "p", data, at: "2026-12-02T00:00:00Z", starts: true, actor_id: null, cause_run_id: null, depth: 0, ...extra }) as never;
    expect(eventExit(ev("message.received"), run, ["replied"])).toBe("replied");
    expect(eventExit(ev("message.received"), run, ["booked"])).toBeNull();
    expect(eventExit(ev("stage.changed", { to: "contacted" }), run, ["stage_left"])).toBe("stage_left");
    expect(eventExit(ev("stage.changed", { to: "signed" }), run, ["signed", "stage_left"])).toBe("signed");
    expect(eventExit(ev("form.submitted", { entryType: "complete", formKind: "signup" }), run, ["signed"])).toBe("signed");
    expect(eventExit(ev("message.received", {}, { at: "2026-11-30T00:00:00Z" }), run, ["replied"])).toBeNull(); // before the run started
    expect(eventExit(ev("stage.changed", { to: "contacted" }, { cause_run_id: "r" }), run, ["stage_left"])).toBeNull(); // its own step
  });
});

// ---------------------------------------------------------------------------------------------

describe("the runner", () => {
  let db: Db;
  let clock: Date;
  let deps: EngineDeps;
  /** Switches an automation's mode; the clock then catches up with the database's (the switch's own time). */
  const mode = async (key: string, m: "off" | "test" | "on") => {
    const r = await setMode(db, key, m, ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    return r;
  };
  const advance = (minutes: number) => {
    clock = new Date(clock.getTime() + minutes * 60_000);
  };
  const tickAll = async () => {
    for (let i = 0; i < 10; i++) {
      const e = await processEvents(deps);
      const r = await runDue(deps, { budgetMs: 0 });
      if (!e.processed && !r.claimed) return;
    }
  };

  const person = async (over: Record<string, unknown> = {}) => {
    const fields = { full_name: "Jane Doe", email: `jane${Math.random().toString(36).slice(2, 8)}@example.com`, phone: null, origin: "website", stage: "new", plan: null, kind: "lead", license_number: null, ...over };
    const [{ id }] = await db.query<{ id: string }>(
      "insert into spiral.people (full_name, email, phone, origin, stage, plan, kind, license_number) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
      [fields.full_name, fields.email, fields.phone, fields.origin, fields.stage, fields.plan, fields.kind, fields.license_number],
    );
    return id;
  };
  const runs = (personId: string) =>
    db.query<{ key: string; status: string; test: boolean; exit_reason: string | null }>(
      "select a.key, r.status, r.test, r.exit_reason from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id where r.person_id = $1 order by r.started_at, a.key",
      [personId],
    );
  const sent = (personId: string) =>
    db.query<{ channel: string; subject: string | null; purpose: string; automation_step: string; quiet_hours: string }>(
      "select channel, subject, purpose, automation_step, quiet_hours from spiral.messages where person_id = $1 and automation_run_id is not null order by created_at, id",
      [personId],
    );
  const logOf = async (personId: string) =>
    (
      await db.query<{ kind: string; detail: string }>(
        "select l.kind, l.detail from spiral.automation_run_log l join spiral.automation_runs r on r.id = l.run_id where r.person_id = $1 order by l.id",
        [personId],
      )
    ).map((l) => `${l.kind}: ${l.detail}`);
  const signup = (personId: string, entryType: "complete" | "abandoned", plan: string | null = "100%", at?: Date) =>
    emit(db, { type: "form.submitted", personId, data: { formName: "Sign up", formKind: "signup", entryType, plan }, at: at ?? clock });

  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await syncLibrary(db, LIBRARY);
    clock = new Date();
    deps = { db, timeZone: TZ, appUrl: "https://os.spiralny.com", encryptionKey: KEY, mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
  });
  afterEach(async () => {
    await db.close();
  });

  it("never starts from an import, an old event, or an automation that's Off", async () => {
    const id = await person({ plan: "100%" });
    await signup(id, "complete");
    await tickAll();
    expect(await runs(id)).toEqual([]); // Off
    await mode("signup_welcome", "on");
    for (let i = 0; i < 50; i++) await emit(db, { type: "form.submitted", personId: id, data: { formKind: "signup", entryType: "complete", plan: "100%" }, starts: false });
    await signup(id, "complete", "100%", new Date(Date.now() - 86_400_000)); // read late: from before it was switched on
    await tickAll();
    expect(await runs(id)).toEqual([]);
    expect(await db.query("select count(*)::int as n from spiral.automation_events where processed_at is null")).toEqual([{ n: 0 }]);
  });

  it("sends the welcome for their plan, once, through the outbox, with the footer and an unsubscribe link", async () => {
    await mode("signup_welcome", "on");
    await db.query("insert into spiral.settings (key, value) values ('messaging', $1::jsonb)", [JSON.stringify({ companyAddress: "575 Fifth Ave, Floor 14, New York, NY 10017" })]);
    const park = await person({ plan: "Park Your License" });
    const licensed = await person({ plan: "100%", license_number: "10401234567" });
    const newbie = await person({ plan: "90%" });
    // Each sign-up carries the plan its form sent (lib/sync/forms.ts stores the same plan on the person).
    await signup(park, "complete", "Park Your License");
    await signup(licensed, "complete", "100%");
    await signup(newbie, "complete", "90%");
    await tickAll();
    expect((await sent(park)).map((m) => m.automation_step)).toEqual(["park"]);
    // HighLevel sends the 90% and 100% plans one text, licensed or not (the eAccess steps, then "we will associate you").
    expect((await sent(licensed)).map((m) => m.automation_step)).toEqual(["welcome"]);
    expect((await sent(newbie)).map((m) => m.automation_step)).toEqual(["welcome"]);
    const [commission] = await db.query<{ subject: string; body_text: string }>("select subject, body_text from spiral.messages where person_id = $1", [newbie]);
    expect(commission.subject).toBe("✅ Welcome to SPiRALNY – Unlock Your Exclusive Access");
    expect(commission.body_text).toContain("Broker License Number: 10491208776");
    expect(commission.body_text).toContain("Click Here to Create Your SPiRALNY Account: https://os.spiralny.com/f/welcome?t=");
    expect(commission.body_text).toContain("Agent Support Gene Rose Ramos");
    const [m] = await db.query<{ status: string; purpose: string; from_address: string; from_name: string; body_html: string; body_text: string; max_late_at: Date }>(
      "select status, purpose, from_address, from_name, body_html, body_text, max_late_at from spiral.messages where person_id = $1",
      [park],
    );
    expect(m).toMatchObject({ status: "queued", purpose: "automated", from_address: "info@spiralny.com", from_name: "Spiral NY" });
    expect(m.body_html).toContain("575 Fifth Ave, Floor 14, New York, NY 10017");
    expect(m.body_html).toContain("https://os.spiralny.com/u/");
    expect(m.body_html).toContain("https://os.spiralny.com/f/welcome-park-license");
    expect(m.body_text).toContain("Click Here to Create Your SPiRALNY Profile: https://os.spiralny.com/f/welcome-park-license");
    expect(new Date(m.max_late_at).getTime()).toBeGreaterThan(clock.getTime());
    // Signing up again never sends a second welcome.
    await signup(park, "complete", "Park Your License");
    await tickAll();
    expect(await sent(park)).toHaveLength(1);
    expect(await runs(park)).toEqual([{ key: "signup_welcome", status: "done", test: false, exit_reason: null }]);
    expect(await db.query("select kind from spiral.lead_events where person_id = $1 and kind like 'automation%' order by id", [park])).toEqual([
      { kind: "automation_started" },
      { kind: "automation_ended" },
    ]);
  });

  it("Test mode records what it would send and sends nothing", async () => {
    await mode("signup_welcome", "test");
    const id = await person({ plan: "Referral" });
    await signup(id, "complete", "Referral");
    await tickAll();
    expect(await sent(id)).toEqual([]);
    expect(await logOf(id)).toEqual(["started: Started (Test: nothing will be sent).", "step: Checked: no.", "step: Checked: yes.", "would_send: Would email “✅ Welcome to SPiRALNY”.", "done: Finished."]);
    expect(await db.query("select count(*)::int as n from spiral.lead_events where person_id = $1 and kind like 'automation%'", [id])).toEqual([{ n: 0 }]);
    // Going On ends test runs (and a fresh event starts a real one).
    const other = await person({ plan: "100%" });
    await mode("unfinished_signup", "test");
    await signup(other, "abandoned");
    await tickAll();
    expect(await runs(other)).toEqual([{ key: "unfinished_signup", status: "active", test: true, exit_reason: null }]);
    expect(await mode("unfinished_signup", "on")).toEqual({ ok: true, canceled: 1 });
    expect((await runs(other))[0]).toMatchObject({ status: "canceled", exit_reason: "The automation was switched on; test runs ended." });
  });

  it("an unfinished sign-up waits two hours, and stops if they finish, reply or opt out first", async () => {
    await mode("unfinished_signup", "on");
    const finishes = await person({ plan: "100%" });
    const replies = await person({ plan: "100%" });
    const waits = await person({ plan: "100%" });
    const queens = await person({ plan: "Park Your License" });
    const forged = await person({ plan: "100%" });
    for (const id of [finishes, replies, waits]) await signup(id, "abandoned");
    // The page they started on comes from the form (a hidden field): only spiralny.com becomes a link.
    const fromPage = (personId: string, pageUrl: string) =>
      emit(db, { type: "form.submitted", personId, data: { formName: "Sign up", formKind: "signup", entryType: "abandoned", plan: "100%", pageUrl }, at: clock });
    await fromPage(queens, "https://spiralny.com/queens-100-commission-brokerage/?utm_source=x#form");
    await fromPage(forged, "https://spiralny.com.evil.example/login");
    await tickAll();
    // The same visit leaves more unfinished entries: still one run each.
    await signup(waits, "abandoned");
    await tickAll();
    expect((await runs(waits)).length).toBe(1);

    advance(30);
    await upsertPerson(db, { fullName: null, email: (await db.query<{ email: string }>("select email from spiral.people where id = $1", [finishes]))[0].email, phone: null, licenseNumber: null, seenAt: clock, signed: true, origin: "website" });
    await emit(db, { type: "message.received", personId: replies, data: { channel: "sms" }, at: clock });
    advance(100);
    await tickAll();
    expect(await runs(finishes)).toEqual([{ key: "unfinished_signup", status: "exited", test: false, exit_reason: "they signed up" }]);
    expect(await runs(replies)).toEqual([{ key: "unfinished_signup", status: "exited", test: false, exit_reason: "they replied" }]);
    expect(await sent(waits)).toEqual([{ channel: "email", subject: "✅ You're Almost There!", purpose: "automated", automation_step: "almost", quiet_hours: "ignore" }]);
    const linkOf = async (id: string) => (await db.query<{ body_text: string }>("select body_text from spiral.messages where person_id = $1", [id]))[0].body_text;
    const button = "Complete your registration and get started with SPiRALNY today: ";
    expect(await linkOf(waits)).toContain(`${button}https://spiralny.com/100-commission-brokerage/`);
    expect(await linkOf(queens)).toContain(`${button}https://spiralny.com/queens-100-commission-brokerage/\n`);
    expect(await linkOf(forged)).toContain(`${button}https://spiralny.com/100-commission-brokerage/`);
  });

  it("checks for a reply right before sending, even one no event has told it about yet", async () => {
    await mode("unfinished_signup", "on");
    const id = await person({ plan: "100%" });
    await signup(id, "abandoned");
    await tickAll();
    // A reply lands in the database but its event hasn't been read yet (it waits behind this tick).
    advance(121);
    await db.query("insert into spiral.messages (person_id, channel, direction, status, body_text, created_at) values ($1, 'sms', 'in', 'received', 'Hi', $2)", [id, clock.toISOString()]);
    await runDue(deps, { budgetMs: 0 });
    expect(await sent(id)).toEqual([]);
    expect((await runs(id))[0]).toMatchObject({ status: "exited", exit_reason: "they replied" });
  });

  it("waits for info@ to be checked for replies before an email that stops on a reply", async () => {
    deps.mailboxConnected = true;
    await mode("unfinished_signup", "on");
    const id = await person({ plan: "100%" });
    await signup(id, "abandoned");
    await tickAll();
    advance(121);
    await writeMarker(db, "gmail_import_at", new Date(clock.getTime() - 5 * 60_000).toISOString()); // checked 5 minutes ago: too old
    await runDue(deps, { budgetMs: 0 });
    expect(await sent(id)).toEqual([]);
    expect((await logOf(id)).at(-1)).toBe("waiting: Waiting a minute for info@ to be checked for replies first.");
    advance(1);
    await writeMarker(db, "gmail_import_at", clock.toISOString());
    await runDue(deps, { budgetMs: 0 });
    expect(await sent(id)).toHaveLength(1);
  });

  it("skips a send that's too late rather than send it late", async () => {
    await mode("unfinished_signup", "on");
    const id = await person({ plan: "100%" });
    await signup(id, "abandoned");
    await tickAll();
    advance(120 + 1440 + 5); // the server was down for a day past the step's limit
    await runDue(deps, { budgetMs: 0 });
    expect(await sent(id)).toEqual([]);
    expect((await logOf(id)).some((l) => l.startsWith("missed: Not sent: it was due"))).toBe(true);
    expect((await runs(id))[0]).toMatchObject({ status: "done" });
  });

  it("appointments: confirmation now, reminders before it, the day after; moves and cancellations followed; agents skipped", async () => {
    await mode("appointment_reminders", "on");
    const id = await person({ phone: "9175550123" });
    const agent = await person({ phone: "9175550124", kind: "agent", stage: "signed" });
    const start = new Date(clock.getTime() + 3 * 3600_000);
    const appt = async (personId: string, at: Date) =>
      (
        await db.query<{ id: string }>(
          "insert into spiral.appointments (person_id, source, external_id, calendar, title, starts_at, status, location) values ($1, 'google', $2, 'Marcel', 'Call', $3, 'confirmed', 'https://meet.google.com/abc') returning id",
          [personId, `ev-${personId}`, at.toISOString()],
        )
      )[0].id;
    const a1 = await appt(id, start);
    await appt(agent, start);
    for (const [p, a] of [
      [id, a1],
      [agent, "x"],
    ])
      await emit(db, { type: "appointment.booked", personId: p, data: { appointmentId: a, startsAt: start.toISOString(), place: "https://meet.google.com/abc" }, at: clock });
    await tickAll();
    expect(await runs(agent)).toEqual([]);
    expect((await sent(id)).map((m) => `${m.channel}:${m.automation_step}`)).toEqual(["email:confirm_email", "sms:confirm_text"]);
    const [text] = await db.query<{ body_text: string }>("select body_text from spiral.messages where person_id = $1 and channel = 'sms'", [id]);
    expect(text.body_text).toContain("See you in the meeting: https://meet.google.com/abc.");
    expect(text.body_text).toMatch(/Looking forward to our appointment on \w+day, \w+ \d+ at \d+:\d\d [AP]M E[SD]T!/);

    // It moves an hour later: the wait for "1 hour before" follows it.
    const later = new Date(start.getTime() + 3600_000);
    await db.query("update spiral.appointments set starts_at = $2 where id = $1", [a1, later.toISOString()]);
    await emit(db, { type: "appointment.changed", personId: id, data: { appointmentId: a1, startsAt: later.toISOString() }, at: clock });
    await tickAll();
    const [r] = await db.query<{ next_run_at: Date }>("select next_run_at from spiral.automation_runs where person_id = $1", [id]);
    expect(new Date(r.next_run_at).toISOString()).toBe(new Date(later.getTime() - 3600_000).toISOString());

    clock = new Date(later.getTime() - 3600_000);
    await tickAll();
    expect((await sent(id)).map((m) => m.automation_step)).toEqual(["confirm_email", "confirm_text", "hour_email", "hour_text"]);
    expect((await sent(id)).find((m) => m.automation_step === "hour_text")?.quiet_hours).toBe("skip");
    clock = new Date(later.getTime() - 5 * 60_000);
    await tickAll();
    expect((await sent(id)).map((m) => m.automation_step).slice(4)).toEqual(["start_email", "start_text"]);
    clock = new Date(later.getTime() + 1440 * 60_000);
    await tickAll();
    expect(await db.query("select t.name from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = $1", [id])).toEqual([{ name: "2025 campaign" }]);
    expect((await runs(id))[0]).toMatchObject({ status: "done" });

    // Another lead's appointment is canceled before the reminders: the run ends.
    const other = await person({ phone: "9175550125" });
    const a2 = await appt(other, new Date(clock.getTime() + 5 * 3600_000));
    await emit(db, { type: "appointment.booked", personId: other, data: { appointmentId: a2, startsAt: new Date(clock.getTime() + 5 * 3600_000).toISOString() }, at: clock });
    await tickAll();
    await emit(db, { type: "appointment.canceled", personId: other, data: { appointmentId: a2 }, at: clock });
    await tickAll();
    expect(await runs(other)).toEqual([{ key: "appointment_reminders", status: "exited", test: false, exit_reason: "the appointment was canceled" }]);
    expect((await sent(other)).map((m) => m.automation_step)).toEqual(["confirm_email", "confirm_text"]); // no appointment place given: the fallback words
  });

  it("an automation never starts itself, and chains stop three deep", async () => {
    const tagLoop = (key: string, on: string, add: string) => ({
      key,
      name: key,
      description: "",
      definition: { trigger: { event: "tag.added", match: { tag: on } }, steps: [{ id: "t", type: "add_tag", tag: add }] },
    });
    await syncLibrary(db, [tagLoop("loop_self", "a", "a"), tagLoop("chain_1", "b", "c"), tagLoop("chain_2", "c", "d"), tagLoop("chain_3", "d", "e"), tagLoop("chain_4", "e", "f")]);
    for (const k of ["loop_self", "chain_1", "chain_2", "chain_3", "chain_4"]) await mode(k, "on");
    const id = await person();
    await emit(db, { type: "tag.added", personId: id, data: { tag: "a" }, at: clock });
    await emit(db, { type: "tag.added", personId: id, data: { tag: "b" }, at: clock });
    await tickAll();
    const started = (await runs(id)).map((r) => r.key).sort();
    expect(started).toEqual(["chain_1", "chain_2", "chain_3", "loop_self"]); // chain_4 would be depth 3
    expect(MAX_DEPTH).toBe(3);
    const tags = (await db.query<{ name: string }>("select t.name from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = $1 order by 1", [id])).map((t) => t.name);
    expect(tags).toEqual(["a", "c", "d", "e"]);
  });

  it("a step that keeps failing is tried again, then stops with the reason", async () => {
    await syncLibrary(db, [{ key: "bad_stage", name: "Bad", description: "", definition: { trigger: { event: "tag.added", match: { tag: "go" } }, steps: [{ id: "s", type: "stage", to: "contacted" }] } }]);
    await mode("bad_stage", "on");
    // Corrupt the compiled program behind the schema's back: the database refuses the stage.
    await db.query(
      `update spiral.automation_versions v set program = '[{"op":"step","step":{"id":"s","type":"stage","to":"bogus"}}]'::jsonb
        from spiral.automations a where a.id = v.automation_id and a.key = 'bad_stage'`,
    );
    const id = await person();
    await emit(db, { type: "tag.added", personId: id, data: { tag: "go" }, at: clock });
    await tickAll();
    expect((await runs(id))[0]).toMatchObject({ status: "active" });
    for (let i = 0; i < 2; i++) {
      advance(6);
      await runDue(deps, { budgetMs: 0 });
    }
    const [r] = await db.query<{ status: string; error: string }>("select status, error from spiral.automation_runs where person_id = $1", [id]);
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/check constraint/i);
    expect(await db.query("select stage from spiral.people where id = $1", [id])).toEqual([{ stage: "new" }]);
  });

  it("counts failures per step: one that went through after two tries leaves the next step its own three", async () => {
    await syncLibrary(db, [
      { key: "two_steps", name: "Two", description: "", definition: { trigger: { event: "tag.added", match: { tag: "go" } }, steps: [{ id: "t", type: "add_tag", tag: "ok" }, { id: "s", type: "stage", to: "contacted" }] } },
    ]);
    await mode("two_steps", "on");
    await db.query(
      `update spiral.automation_versions v set program = '[{"op":"step","step":{"id":"t","type":"add_tag","tag":"ok"}},{"op":"step","step":{"id":"s","type":"stage","to":"bogus"}}]'::jsonb
        from spiral.automations a where a.id = v.automation_id and a.key = 'two_steps'`,
    );
    const id = await person();
    await emit(db, { type: "tag.added", personId: id, data: { tag: "go" }, at: clock });
    await processEvents(deps);
    // As if the tag step had failed twice before going through now.
    await db.query("update spiral.automation_runs set attempts = 2 where person_id = $1", [id]);
    await runDue(deps, { budgetMs: 0 });
    expect(await db.query("select status, attempts from spiral.automation_runs where person_id = $1", [id])).toEqual([{ status: "active", attempts: 1 }]);
  });

  it("can be stopped by hand, and switching an automation Off stops its runs", async () => {
    await mode("unfinished_signup", "on");
    const a = await person({ plan: "100%" });
    const b = await person({ plan: "100%" });
    await signup(a, "abandoned");
    await signup(b, "abandoned");
    await tickAll();
    const [{ id: runA }] = await db.query<{ id: string }>("select id from spiral.automation_runs where person_id = $1", [a]);
    expect(await stopRunByHand(db, runA, "Marcel")).toBe(true);
    expect(await stopRunByHand(db, runA, "Marcel")).toBe(false);
    expect((await runs(a))[0]).toMatchObject({ status: "canceled", exit_reason: "stopped by Marcel" });
    const [last] = await db.query<{ detail: string }>("select detail from spiral.automation_run_log where run_id = $1 order by id desc limit 1", [runA]);
    expect(last.detail).toBe("Stopped by Marcel.");
    expect(await mode("unfinished_signup", "off")).toEqual({ ok: true, canceled: 1 });
    advance(200);
    await tickAll();
    expect(await sent(b)).toEqual([]);
  });

  it("stage follow-ups start from the team's move, stop when they leave the stage, and imported stages start nothing", async () => {
    await mode("thinking_follow_up", "on");
    const id = await person({ stage: "contacted", phone: "9175550130" });
    expect(await moveStage(db, ME, { id, from: "contacted", to: "thinking" })).toEqual({ ok: true });
    await tickAll();
    expect(await runs(id)).toEqual([{ key: "thinking_follow_up", status: "active", test: false, exit_reason: null }]);
    await moveStage(db, ME, { id, from: "thinking", to: "getting_license" });
    await tickAll();
    expect((await runs(id))[0]).toMatchObject({ status: "exited", exit_reason: "they moved to another stage" });

    const imported = await person({ stage: "thinking", origin: "highlevel" });
    await emit(db, { type: "stage.changed", personId: imported, data: { from: null, to: "thinking" }, starts: false });
    await tickAll();
    expect(await runs(imported)).toEqual([]);
  });
});

describe("events from the rest of Spiral OS", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });
  afterEach(async () => {
    await db.close();
  });
  const events = async (personId?: string) =>
    (
      await db.query<{ type: string; data: Record<string, unknown>; starts: boolean; actor_id: string | null }>(
        `select type, data, starts, actor_id from spiral.automation_events ${personId ? "where person_id = $1" : ""} order by id`,
        personId ? [personId] : [],
      )
    ).map((e) => `${e.type}${e.starts ? "" : " (never starts)"}${e.actor_id ? " by hand" : ""} ${JSON.stringify(e.data)}`);

  it("website leads may start automations; the old lead sheet never does", async () => {
    await db.transaction(async (tx) => {
      await upsertPerson(tx, { fullName: "Web", email: "web@example.com", phone: null, licenseNumber: null, seenAt: new Date(), signed: true, origin: "website" });
      await upsertPerson(tx, { fullName: "Sheet", email: "sheet@example.com", phone: null, licenseNumber: null, seenAt: new Date(), signed: false, origin: "lead_sheet", setStage: false });
    });
    expect(await events()).toEqual([
      'lead.created {"via":"website"}',
      'stage.changed {"to":"signed","from":null,"reason":"signed_up"}',
      'lead.created (never starts) {"via":"lead_sheet"}',
    ]);
  });

  it("the team's moves, calls, removals; texts in and out; opt-outs", async () => {
    const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, phone, origin) values ('Jo', 'jo@example.com', '9175550140', 'manual') returning id");
    await logContact(db, ME, { id, channel: "call", outcome: "talked" });
    await moveStage(db, ME, { id, from: "contacted", to: "thinking" });
    await receiveSms(db, { sid: "SM1", from: "+19175550140", to: "+16465510590", body: "Sounds good", media: [], optOutType: null }, { appUrl: null });
    await receiveSms(db, { sid: "SM2", from: "+19175550140", to: "+16465510590", body: "STOP", media: [], optOutType: "STOP" }, { appUrl: null });
    await db.transaction((tx) => suppress(tx, { channel: "email", address: "jo@example.com", reason: "imported", personId: id }));
    await removeLead(db, ME, { id });
    expect(await events(id)).toEqual([
      'contact.made by hand {"channel":"call","outcome":"talked"}',
      'stage.changed by hand {"to":"contacted","from":"new","reason":"contact"}',
      'stage.changed by hand {"to":"thinking","from":"contacted","reason":"hand"}',
      expect.stringMatching(/^message\.received \{"channel":"sms","messageId":"[0-9a-f-]+"\}$/),
      'opted_out {"reason":"stop","channel":"sms"}',
      'opted_out (never starts) {"reason":"imported","channel":"email"}',
      "lead.removed by hand {}",
    ]);
    // A text from a new number makes a lead and says so.
    const r = await receiveSms(db, { sid: "SM3", from: "+19175550199", to: "+16465510590", body: "Hi", media: [], optOutType: null }, { appUrl: null });
    expect(await events(r.personId)).toEqual(['lead.created {"via":"phone"}', expect.stringMatching(/^message\.received/)]);
  });
});
