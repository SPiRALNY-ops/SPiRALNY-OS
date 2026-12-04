/**
 * Regression (a bug fixed in review): alertTeam sends only to the assignee when the lead has one, and only if that assignee has a
 * cell with alerts on. A lead assigned to a teammate who never added a cell (or to OpsLabs, or to a
 * former teammate) texts Spiral NY and nobody is told. Calls fall back to the chosen person and then
 * everyone (ringTargets); alerts don't.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { receiveSms } from "@/lib/messaging/inbound";

const OWNER = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, role, cell_phone, text_alerts) values ($1, 'marcel@spiralny.com', 'owner', '+19175550199', true)", [OWNER]);
  await db.query("insert into spiral.profiles (user_id, email, role, cell_phone, text_alerts) values ($1, 'sam@spiralny.com', 'team', null, true)", [SAM]);
});
afterEach(async () => db.close());

it("a text from a lead whose assignee has no cell still reaches someone on the team", async () => {
  await db.query("insert into spiral.people (full_name, phone, origin, assigned_to) values ('Jane Doe', '9175550134', 'website', $1)", [SAM]);
  await receiveSms(db, { sid: "SM1", from: "+19175550134", to: "+16465510590", body: "Can we talk today?", media: [], optOutType: null }, { appUrl: null });
  const alerts = await db.query("select to_address from spiral.messages where purpose = 'alert'");
  expect(alerts.length).toBeGreaterThan(0);
});
