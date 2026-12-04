/**
 * Regression (a bug fixed in review): a run starts at the moment the event is *processed*, and its "since" (eventExit, stateExit)
 * and stageAtStart are taken then. When the lead finishes their sign-up after abandoning it but
 * before the abandoned event is processed (both WPForms emails read in the same minute's check, or
 * the events processor behind), the run starts with stageAtStart = "signed", the "complete" event is
 * older than the run, so neither check stops it: "You're Almost There!" goes to someone who signed up.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { upsertPerson } from "@/lib/people";
import { processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";
import { LIBRARY } from "@/lib/automations/library";

const TZ = "America/New_York";
let db: Db;
let clock: Date;
let deps: EngineDeps;

beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await syncLibrary(db, LIBRARY);
  await setMode(db, "unfinished_signup", "on", null);
  clock = new Date(Date.now() + 1000);
  deps = { db, timeZone: TZ, appUrl: "https://os.spiralny.com", encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
});
afterEach(async () => db.close());

const tickAll = async () => {
  for (let i = 0; i < 10; i++) {
    const e = await processEvents(deps);
    const r = await runDue(deps, { budgetMs: 0 });
    if (!e.processed && !r.claimed) return;
  }
};

/** What lib/sync/forms.ts does for one WPForms email (person upserted, then form.submitted at the email's time). */
async function formEmail(entryType: "abandoned" | "complete", at: Date) {
  return db.transaction(async (tx) => {
    const personId = await upsertPerson(tx, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      phone: null,
      licenseNumber: null,
      seenAt: at,
      signed: entryType === "complete",
      plan: "100%",
      origin: "website",
    });
    await emit(tx, { type: "form.submitted", personId: personId!, at, data: { formKind: "signup", entryType, plan: "100%" } });
    return personId!;
  });
}

it("no 'You're Almost There!' for someone who finished signing up before the abandoned entry was processed", async () => {
  // 10:00:00 the abandoned-entry email, 10:00:40 the completed one: the same minute's form check reads both.
  const id = await formEmail("abandoned", clock);
  await formEmail("complete", new Date(clock.getTime() + 40_000));
  clock = new Date(clock.getTime() + 60_000);
  await tickAll();
  expect((await db.query<{ stage: string }>("select stage from spiral.people where id = $1", [id]))[0].stage).toBe("signed");

  clock = new Date(clock.getTime() + 2 * 3600_000 + 60_000);
  await tickAll();
  const sent = await db.query<{ subject: string }>("select subject from spiral.messages where person_id = $1 and automation_run_id is not null", [id]);
  expect(sent.map((m) => m.subject)).not.toContain("✅ You're Almost There!");
});

it("the first-contact nudge isn't texted to a new lead who texted Spiral NY before their lead.created event was processed", async () => {
  const { receiveSms } = await import("@/lib/messaging/inbound");
  await setMode(db, "new_lead_first_contact", "on", null);
  await new Promise((r) => setTimeout(r, 20));
  const formAt = new Date();
  // The website form makes the lead (lead.created via website, at the form's time).
  const id = await db.transaction(async (tx) =>
    (await upsertPerson(tx, { fullName: "Sam Lee", email: "sam@example.com", phone: "9175550177", licenseNumber: null, seenAt: formAt, signed: false, origin: "website" }))!,
  );
  // Ten seconds later they text: "Hi, I just applied".
  await receiveSms(db, { sid: "SMx1", from: "+19175550177", to: "+16465510590", body: "Hi, I just applied", media: [], optOutType: null }, { appUrl: null });
  // The automations tick runs 30 seconds after the form.
  clock = new Date(formAt.getTime() + 30_000);
  await tickAll();
  clock = new Date(clock.getTime() + 31 * 60_000);
  await tickAll();
  const sent = await db.query<{ automation_step: string }>("select automation_step from spiral.messages where person_id = $1 and automation_run_id is not null", [id]);
  expect(sent.map((m) => m.automation_step)).not.toContain("nudge_text");
});

it("a card dragged to Not interested and put back with Undo (before the tick) gets no nurture emails", async () => {
  const { moveStage } = await import("@/lib/leads/mutations");
  await setMode(db, "not_interested_nurture", "on", null);
  await new Promise((r) => setTimeout(r, 20));
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage) values ('Jane Doe', 'jane2@example.com', 'website', 'contacted') returning id");
  const ME = "11111111-1111-4111-8111-111111111111";
  // A mis-drag, then Undo a few seconds later.
  expect(await moveStage(db, ME, { id, from: "contacted", to: "not_interested" })).toEqual({ ok: true });
  expect(await moveStage(db, ME, { id, from: "not_interested", to: "contacted" })).toEqual({ ok: true });
  clock = new Date(Date.now() + 20_000); // the next automations tick
  await tickAll();
  const runs = await db.query<{ status: string }>("select status from spiral.automation_runs where person_id = $1", [id]);
  // Either never started, or ended by the move back: never an active nurture for someone in Contacted.
  expect(runs.filter((r) => r.status === "active")).toEqual([]);
});
