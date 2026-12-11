/**
 * The builder: drafts beside the published version, publishing (checked in words), a library
 * automation that's been changed by hand never overwritten by the library again, new automations
 * (never published until someone does), archiving, and test runs that show what a lead would get
 * and when, changing nothing.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { archiveAutomation, createAutomation, discardDraft, keyFor, publishDraft, saveDraft } from "./builder";
import type { Definition } from "./definition";
import { dryRun } from "./dry-run";
import { setMode, syncLibrary } from "./engine";
import { LIBRARY } from "./library";
import { automationForBuilder, automationFolders, listAutomations } from "./queries";

const ME = "11111111-1111-4111-8111-111111111111";
const TZ = "America/New_York";

describe("the builder", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await syncLibrary(db, LIBRARY);
  });

  it("library automations sit in folders; one a person published is never overwritten by the library", async () => {
    expect(await automationFolders(db)).toEqual(["Follow-ups", "Meetings", "New leads", "Offers", "Sign-ups"]);
    const b = (await automationForBuilder(db, "ce_coupon"))!;
    expect(b.summary).toMatchObject({ source: "library", folder: "Offers", version: 1, customized: false, draftSavedAt: null });
    const edited = { ...b.published!, steps: [{ ...(b.published!.steps[0] as Extract<Definition["steps"][number], { type: "email" }>), subject: "Your CE coupon, from Marcel" }] };
    expect(await saveDraft(db, "ce_coupon", { name: "CE coupon", description: "Ours now.", folder: "Offers", definition: edited }, ME)).toEqual({ ok: true });
    expect((await automationForBuilder(db, "ce_coupon"))!.summary.draftSavedAt).not.toBeNull();
    expect(await publishDraft(db, "ce_coupon", ME)).toEqual({ ok: true, version: 2 });
    const after = (await automationForBuilder(db, "ce_coupon"))!;
    expect(after.summary).toMatchObject({ name: "CE coupon", customized: true, version: 2, draftSavedAt: null });
    // The library (in code) still says otherwise: it no longer wins.
    expect(await syncLibrary(db, LIBRARY)).toEqual({ created: 0, published: 0 });
    expect((await automationForBuilder(db, "ce_coupon"))!.summary.name).toBe("CE coupon");
    const [{ published_by }] = await db.query<{ published_by: string }>("select published_by from spiral.automation_versions v join spiral.automations a on a.id = v.automation_id where a.key = 'ce_coupon' and number = 2");
    expect(published_by).toBe(ME);
  });

  it("a new automation is a draft until published; publishing checks it in words", async () => {
    const made = await createAutomation(db, { name: "Thank-you after a meeting", folder: "Meetings", event: "appointment.booked" }, ME);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.key).toMatch(/^thank_you_after_a_meeting_[0-9a-f]{4}$/);
    const listed = (await listAutomations(db)).find((a) => a.key === made.key)!;
    expect(listed).toMatchObject({ unpublished: true, source: "custom", mode: "off", folder: "Meetings", version: 0 });
    expect(await discardDraft(db, made.key)).toMatchObject({ ok: false, error: expect.stringContaining("never been published") });

    const draft = (await automationForBuilder(db, made.key))!.draft!;
    const broken = { ...draft, definition: { ...draft.definition, steps: [{ id: "email_1", type: "email", subject: "", body: "Hi", maxLateMinutes: 60 }] } };
    await saveDraft(db, made.key, broken, ME);
    expect(await publishDraft(db, made.key, ME)).toEqual({ ok: false, error: "Step 1 (Email): the subject is empty." });
    const fixed = {
      ...draft,
      definition: { ...draft.definition, steps: [{ id: "wait_1", type: "before_appointment", minutes: -1440 }, { id: "email_1", type: "email", subject: "Thanks for meeting us", body: "Hi {{first_name|there}}, thanks for meeting on {{appointment_date}}.", maxLateMinutes: 1440 }] },
    };
    await saveDraft(db, made.key, fixed, ME);
    expect(await publishDraft(db, made.key, ME)).toEqual({ ok: true, version: 1 });
    expect(await publishDraft(db, made.key, ME)).toEqual({ ok: false, error: "There are no changes to publish." });

    expect(await archiveAutomation(db, "ce_coupon", ME)).toMatchObject({ ok: false });
    await setMode(db, made.key, "test", ME);
    expect(await archiveAutomation(db, made.key, ME)).toEqual({ ok: true });
    expect((await listAutomations(db)).some((a) => a.key === made.key)).toBe(false);
    expect((await db.query<{ mode: string }>("select mode from spiral.automations where key = $1", [made.key]))[0].mode).toBe("off");
    expect(await saveDraft(db, made.key, fixed, ME)).toEqual({ ok: false, error: "That automation doesn't exist." });
    expect(keyFor("9 lives!")).toMatch(/^a_9_lives_[0-9a-f]{4}$/);
  });

  it("a test run: when each step would happen, the words filled for the lead, checks and quiet hours, nothing changed", async () => {
    const [{ id }] = await db.query<{ id: string }>(
      "insert into spiral.people (full_name, email, phone, origin, stage, plan) values ('Jane Roe', 'jane@example.com', '6465550134', 'website', 'thinking', 'Referral') returning id",
    );
    const d: Definition = {
      trigger: { event: "stage.changed", match: { to: "thinking" } },
      exits: ["replied"],
      oncePerPerson: false,
      steps: [
        { id: "w1", type: "wait", days: 1, at: "21:00" },
        { id: "t1", type: "text", body: "Hi {{first_name|there}}, any questions?", maxLateMinutes: 1440, quietHours: "defer" },
        { id: "i1", type: "if", when: { planIs: ["Referral"] }, then: [{ id: "tag1", type: "add_tag", tag: "referral nudge" }], else: [{ id: "e0", type: "end" }] },
        { id: "i2", type: "if", when: { hasTag: "referral nudge" }, then: [{ id: "e1", type: "email", subject: "For {{first_name}}", body: "Hello {{first_name}}.\n\n[Start here]({{onboarding_link}})", maxLateMinutes: 60 }] },
      ],
    };
    const now = new Date("2026-12-02T15:00:00Z"); // 10:00 AM in New York
    const before = await db.query("select (select count(*) from spiral.messages) + (select count(*) from spiral.automation_runs) + (select count(*) from spiral.person_tags) as n");
    const r = await dryRun(db, d, id, { now, timeZone: TZ, appUrl: "https://os.spiralny.com" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lead).toBe("Jane Roe");
    expect(r.exits).toEqual(["They reply"]);
    expect(r.steps.map((s) => [s.kind, s.at, s.text])).toEqual([
      ["wait", "2026-12-04T02:00:00.000Z", "Wait 1 day, until 9 PM"],
      // 9 PM is quiet hours: the text is held until 9 AM, and the run goes straight on, as a real one does.
      ["send", "2026-12-04T14:00:00.000Z", "Texts (646) 555-0134 (held until the morning)"],
      ["check", null, "Checks whether their plan is Referral: yes."],
      ["change", "2026-12-04T02:00:00.000Z", "Add the tag “referral nudge”"],
      ["check", null, "Checks whether they have the tag “referral nudge”: yes."],
      ["send", "2026-12-04T02:00:00.000Z", "Emails jane@example.com"],
      ["stop", "2026-12-04T02:00:00.000Z", "Finished."],
    ]);
    expect(r.steps[1].preview).toEqual({ body: "Hi Jane, any questions?" });
    expect(r.steps[5].preview?.subject).toBe("For Jane");
    // The words as written (Try it shows a link as its words): their own Welcome form for their plan.
    expect(r.steps[5].preview?.body).toContain("[Start here](https://os.spiralny.com/f/welcome-referral?t=test-welcome-referral)");
    expect(await db.query("select (select count(*) from spiral.messages) + (select count(*) from spiral.automation_runs) + (select count(*) from spiral.person_tags) as n")).toEqual(before);

    // A meeting automation with no meeting coming up: it says so and pretends one tomorrow at 2 PM.
    const reminders = LIBRARY.find((a) => a.key === "appointment_reminders")!.definition as Definition;
    const m = await dryRun(db, reminders, id, { now, timeZone: TZ, appUrl: null });
    expect(m.ok && m.notes).toEqual(["Jane Roe has no meeting coming up, so this test pretends one tomorrow at 2:00 PM to show the timing."]);
    // A lead who doesn't match the trigger's condition is told so.
    await db.query("update spiral.people set kind = 'agent' where id = $1", [id]);
    const agent = await dryRun(db, reminders, id, { now, timeZone: TZ, appUrl: null });
    expect(agent.ok && agent.notes[0]).toContain("doesn't match it right now");
  });
});

import { allIds, findStep, freshId, insertStep, moveStep, newStep, positionOf, removeStep, replaceStep, updateStep } from "./tree";
import { definitionProblems } from "./validate";

describe("editing the steps", () => {
  it("inserts at any +, changes, moves within its list and removes, never touching the original", () => {
    const start: Definition["steps"] = [newStep([], "wait"), { id: "if_1", type: "if", when: { hasEmail: true }, then: [], else: [] }];
    const original = JSON.stringify(start);
    let s = insertStep(start, { parent: "if_1", side: "then" }, 0, newStep(start, "email"));
    s = insertStep(s, { parent: "if_1", side: "else" }, 0, newStep(s, "text"));
    s = insertStep(s, { parent: null }, 0, newStep(s, "alert"));
    expect(allIds(s)).toEqual(["alert_1", "wait_1", "if_1", "email_1", "text_1"]);
    expect(freshId(s, "email")).toBe("email_2");
    s = updateStep(s, "email_1", { subject: "Changed" });
    expect((findStep(s, "email_1") as { subject: string }).subject).toBe("Changed");
    s = moveStep(s, "alert_1", 1);
    expect(s.map((x) => x.id)).toEqual(["wait_1", "alert_1", "if_1"]);
    expect(moveStep(s, "email_1", -1)).toEqual(s); // already first in its list
    expect(positionOf(s, "if_1")).toEqual({ index: 2, length: 3 });
    s = replaceStep(s, "wait_1", { id: "wait_1", type: "wait", at: "10:00" });
    expect(findStep(s, "wait_1")).toEqual({ id: "wait_1", type: "wait", at: "10:00" });
    s = removeStep(s, "text_1");
    expect(allIds(s)).toEqual(["wait_1", "alert_1", "if_1", "email_1"]);
    expect(JSON.stringify(start)).toBe(original);
    // Every new step is publishable as it is, except a tag (which needs its name).
    for (const t of ["email", "text", "alert", "wait", "if", "stage", "task", "end"] as const) {
      const steps = t === "if" ? [{ ...newStep([], "if"), then: [newStep([], "end")] } as Definition["steps"][number]] : [newStep([], t)];
      expect(definitionProblems({ trigger: { event: "tag.added" }, exits: [], oncePerPerson: false, steps }), t).toEqual([]);
    }
    expect(definitionProblems({ trigger: { event: "tag.added" }, exits: [], oncePerPerson: false, steps: [newStep([], "add_tag")] })).toEqual(["Step 1 (Add a tag): choose the tag."]);
  });
});

import { fromRules, ruleProblems, toRules } from "@/components/automations/conditions";

describe("checks as rows", () => {
  it("every condition the library uses opens as rows and comes back meaning the same", () => {
    const shapes = [{ planIs: ["Park Your License"] }, { hasLicense: true }, { kindIs: "lead" }, { stageIs: ["new"] }, { hasTag: "vip" }] as const;
    for (const c of shapes) expect(toRules(c as never), JSON.stringify(c)).not.toBeNull();
    // "a lead, not an agent" reads as "must not be a Spiral NY agent".
    expect(toRules({ kindIs: "lead" })).toEqual({ join: "all", rules: [{ kind: "agent", not: true }] });
    expect(fromRules(toRules({ kindIs: "lead" })!)).toEqual({ not: { kindIs: "agent" } });
    const both = { any: [{ hasTag: "vip" }, { not: { stageIs: ["signed"] } }] } as const;
    expect(fromRules(toRules(both as never)!)).toEqual(both);
    expect(fromRules({ join: "all", rules: [] })).toBeUndefined();
    expect(toRules(undefined)).toEqual({ join: "all", rules: [] });
    // Shapes rows can't show (nested groups) are shown in words instead.
    expect(toRules({ all: [{ any: [{ hasEmail: true }, { hasPhone: true }] }, { hasLicense: true }] } as never)).toBeNull();
    expect(ruleProblems({ join: "all", rules: [{ kind: "tag", not: false, tag: " " }, { kind: "stage", not: false, stages: [] }] })).toEqual(["Choose the tag.", "Choose at least one stage."]);
  });
});
