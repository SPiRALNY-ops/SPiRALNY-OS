/**
 * An archived automation can still be switched On, and then runs unseen. setMode
 * (lib/automations/engine.ts) and setAutomationMode (app/(os)/settings/automation-actions.ts) look the
 * automation up by key without `archived_at is null`, and liveAutomations() doesn't filter archived
 * ones either. A second tab (or teammate) still showing the builder for an automation someone just
 * archived switches it On: it starts runs and emails leads, while Settings no longer lists it
 * (listAutomations filters archived) and its builder page is a 404, so nobody can switch it off.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { archiveAutomation, createAutomation, publishDraft } from "@/lib/automations/builder";
import { processEvents, runDue, setMode, type EngineDeps } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";
import { listAutomations } from "@/lib/automations/queries";

const ME = "11111111-1111-4111-8111-111111111111";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("an archived automation can't be switched On, and never runs", async () => {
  const made = await createAutomation(db, { name: "VIP follow-up", folder: null, event: "tag.added" }, ME);
  if (!made.ok) throw new Error(made.error);
  expect(await publishDraft(db, made.key, ME)).toMatchObject({ ok: true });
  expect(await archiveAutomation(db, made.key, ME)).toEqual({ ok: true });
  expect((await listAutomations(db)).map((a) => a.key)).not.toContain(made.key);

  // A stale page's switch.
  const r = await setMode(db, made.key, "on", ME);

  await new Promise((res) => setTimeout(res, 20));
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', 'jane@x.com', 'website') returning id");
  await db.transaction((tx) => emit(tx, { type: "tag.added", personId: id, data: { tag: "vip" } }));
  const deps: EngineDeps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => new Date(Date.now() + 1000) };
  await processEvents(deps);
  await runDue(deps, { budgetMs: 0 });
  const runs = await db.query("select status from spiral.automation_runs");
  const sent = await db.query("select subject from spiral.messages where automation_run_id is not null");
  expect({ switched: r.ok, runs, sent }).toEqual({ switched: false, runs: [], sent: [] });
});
