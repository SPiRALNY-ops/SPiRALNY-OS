/**
 * Review round 5's smaller findings, one test each:
 * - Initials took a credential as the last name ("Adam W. Krzesniak CBR" → "AC").
 * - The list's "Came in" mixed "Tue, Dec 1" with "Nov 25" in one column.
 * - "Try it" said "has no mobile number" where the composer said the number "isn't a full US number".
 * - The cutover's "The last 7 days, side by side" showed HighLevel's capitals ("JENNIFER OHLSSON").
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { sideBySide } from "@/lib/cutover/status";
import { dayLabel, initials } from "@/lib/leads/format";
import { DefinitionSchema } from "@/lib/automations/definition";
import { dryRun } from "@/lib/automations/dry-run";
import { cantText } from "@/lib/phone";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("initials skip a credential or suffix after the name, but not a name typed in capitals", () => {
  expect(initials("Adam W. Krzesniak CBR")).toBe("AK");
  expect(initials("John Smith Jr.")).toBe("JS");
  expect(initials("Mary Ann Lee III")).toBe("ML");
  expect(initials("JOHN LEE")).toBe("JL");
  expect(initials("Jane Doe")).toBe("JD");
  expect(initials("Cher")).toBe("C");
});

it("a column of dates has one style: no weekday for the last few days", () => {
  const today = "2026-12-04";
  expect(dayLabel("2026-12-01", today)).toBe("Tue, Dec 1");
  expect(dayLabel("2026-12-01", today, { weekday: false })).toBe("Dec 1");
  expect(dayLabel("2026-12-03", today, { weekday: false })).toBe("Yesterday");
  expect(dayLabel("2025-11-25", today, { weekday: false })).toBe("Nov 25, 2025");
});

it("Try it says why a lead can't be texted in the composer's words", async () => {
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, phone, origin, stage) values ('Jane Doe', '12345', 'phone', 'new') returning id");
  const def = DefinitionSchema.parse({ trigger: { event: "tag.added" }, steps: [{ id: "t1", type: "text", body: "Hi, it's SPiRALNY. Reply STOP to opt out.", maxLateMinutes: 1440, quietHours: "defer" }] });
  const r = await dryRun(db, def, id, { now: new Date("2026-12-04T17:00:00Z"), timeZone: "America/New_York", appUrl: null });
  if (!r.ok) throw new Error(r.error);
  expect(r.steps.find((s) => s.kind === "skip")?.text).toBe(`Wouldn't text: ${cantText("12345")}.`);
  expect(cantText("12345")).toBe("their number can't get texts (it isn't a full US number)");
  expect(cantText(null)).toBe("they have no mobile number");
});

it("the cutover's side-by-side shows names typed in capitals as names", async () => {
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage) values ('JENNIFER OHLSSON', 'jo@x.com', 'website', 'new') returning id");
  await db.query(
    `insert into spiral.messages (person_id, channel, direction, status, purpose, provider, to_address, subject, body_text, sent_at)
     values ($1, 'email', 'out', 'sent', 'automated', 'highlevel', 'jo@x.com', 'Welcome', 'Hi', now())`,
    [id],
  );
  const r = await sideBySide(db);
  expect(r.rows.map((x) => x.name)).toEqual(["Jennifer Ohlsson"]);
});
