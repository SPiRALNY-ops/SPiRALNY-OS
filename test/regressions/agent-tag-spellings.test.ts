/**
 * Spiral NY confirmed its agent tags (2026-12-11) as: spiralny agent, welcome new agent, welcome new agent no
 * license, referral agent, park license, successful licensing association. HighLevel spells two of them
 * "no licence" and "asociation", and Spiral OS matched only those exact words: a teammate who typed the tag the
 * usual way made a new tag that never started the welcome automation (the card stayed put, no email), and a
 * HighLevel tag corrected to the usual spelling no longer marked an agent. Now a tag matches however it's spelled.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { automationsByTag } from "@/lib/automations/queries";
import { matches } from "@/lib/automations/events";
import { processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { LIBRARY } from "@/lib/automations/library";
import { placement, reasonsFor } from "@/lib/highlevel/map";
import { isAgentTag } from "@/lib/highlevel/rules";
import { addTag } from "@/lib/leads/messaging";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";
import { tagKey } from "@/lib/tag-key";

const ME = "11111111-1111-4111-8111-111111111111";
const CONFIRMED = ["spiralny agent", "welcome new agent", "welcome new agent no license", "referral agent", "park license", "successful licensing association"];
const IN_HIGHLEVEL = ["spiralny agent", "welcome new agent", "welcome new agent no licence", "referral agent", "park license", "successful licensing asociation"];

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("the confirmed list and HighLevel's spellings are the same six agent tags; a lead tag is not one", () => {
  expect(CONFIRMED.map(tagKey)).toEqual(IN_HIGHLEVEL.map(tagKey));
  for (const t of [...CONFIRMED, ...IN_HIGHLEVEL, "Successful  Licensing Association ", "Welcome New Agent No Licence"]) expect(isAgentTag(t), t).toBe(true);
  for (const t of ["spiralny agents lead", "agent", "welcome", "100% benefits", "licensing"]) expect(isAgentTag(t), t).toBe(false);
});

it("the import places a contact with any of the confirmed spellings in Signed as an agent", () => {
  const now = new Date("2026-12-11T15:00:00Z");
  for (const tag of CONFIRMED) {
    const c = { tags: [tag], lastActivity: null };
    expect(placement(c, {}, [], now, (d) => d), tag).toMatchObject({ stage: "signed", kind: "agent" });
    expect(reasonsFor(c, {}), tag).toContain("tag");
  }
  expect(placement({ tags: ["spiralny agents lead"], lastActivity: null }, {}, [], now, (d) => d).kind).toBe("lead");
});

it("a tag trigger matches either spelling, and the tag picker says so", async () => {
  expect(matches({ tag: "Successful licensing association" }, { tag: "successful licensing asociation" })).toBe(true);
  expect(matches({ tag: "successful licensing" }, { tag: "successful licensing asociation" })).toBe(false);
  await syncLibrary(db, LIBRARY);
  expect((await automationsByTag(db)).get("successful licensing association").map((a) => a.key)).toContain("licensing_association_welcome");
});

it("tagging a lead “successful licensing association” moves them to Signed and sends the welcome email", async () => {
  await syncLibrary(db, LIBRARY);
  await writeSettings(db, ME, { ...DEFAULT_SETTINGS, companyAddress: "575 Fifth Ave, Floor 14, New York, NY 10017" });
  await setMode(db, "licensing_association_welcome", "on", ME);
  let clock = new Date(Date.now() + 1000);
  const deps: EngineDeps = { db, timeZone: "America/New_York", appUrl: "https://os.spiralny.com", encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
  const [{ id }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane Doe', 'jane@example.com', '+19175550123', 'website', 'contacted') returning id",
  );
  expect(await addTag(db, ME, { id, name: "Successful licensing association" })).toMatchObject({ ok: true });
  for (let i = 0; i < 10; i++) {
    clock = new Date(clock.getTime() + 60_000);
    const e = await processEvents(deps);
    const r = await runDue(deps, { budgetMs: 0 });
    if (!e.processed && !r.claimed) break;
  }
  expect(await db.query("select stage from spiral.people where id = $1", [id])).toEqual([{ stage: "signed" }]);
  expect(await db.query("select automation_step, channel from spiral.messages where person_id = $1", [id])).toEqual([{ automation_step: "associated", channel: "email" }]);
});
