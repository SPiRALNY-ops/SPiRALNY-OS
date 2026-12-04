/**
 * signup_welcome picks the welcome email, and {{onboarding_link}} picks the Welcome form, from the
 * lead's *stored* plan (engine.ts: evaluate(planIs) on leadState, automationValues({ plan: state.plan })),
 * not from the sign-up that started the run (its event carries `plan`). upsertPerson never overwrites
 * a plan the team set by hand (edited_fields), so a lead the team had marked "Park Your License" who
 * then pays for the 100% plan gets the Park Your License welcome and a link to the
 * welcome-park-license form (which sets up nothing): no Google account, no Cloud login for an agent
 * who just paid.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";
import { LIBRARY } from "@/lib/automations/library";
import { upsertPerson } from "@/lib/people";

let db: Db;
let deps: EngineDeps;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await syncLibrary(db, LIBRARY);
  await setMode(db, "signup_welcome", "on", null);
  await new Promise((r) => setTimeout(r, 20));
  deps = { db, timeZone: "America/New_York", appUrl: "https://os.spiralny.com", encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => new Date(Date.now() + 1000) };
});
afterEach(async () => db.close());

it("a 100% sign-up gets the 100% welcome and the 100% Welcome form, whatever plan the team noted earlier", async () => {
  // An inquiry the team noted as "Park Your License" (set by hand in Leads).
  const [{ id }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, origin, stage, plan, edited_fields) values ('Jane Doe', 'jane@example.com', 'website', 'contacted', 'Park Your License', array['plan']) returning id",
  );
  // Then she pays for the 100% plan on spiralny.com (lib/sync/forms.ts, one WPForms email).
  const at = new Date();
  await db.transaction(async (tx) => {
    await upsertPerson(tx, { fullName: "Jane Doe", email: "jane@example.com", phone: null, licenseNumber: null, seenAt: at, signed: true, plan: "100%", origin: "website" });
    await emit(tx, { type: "form.submitted", personId: id, at, data: { formKind: "signup", entryType: "complete", plan: "100%" } });
  });
  for (let i = 0; i < 5; i++) {
    await processEvents(deps);
    await runDue(deps, { budgetMs: 0 });
  }
  const [mail] = await db.query<{ subject: string; body_text: string }>("select subject, body_text from spiral.messages where person_id = $1 and automation_run_id is not null", [id]);
  expect(mail.subject).toBe("✅ Welcome to SPiRALNY – Unlock Your Exclusive Access");
  expect(mail.body_text).toContain("/f/welcome?t=");
  expect(mail.body_text).not.toContain("welcome-park-license");
});
