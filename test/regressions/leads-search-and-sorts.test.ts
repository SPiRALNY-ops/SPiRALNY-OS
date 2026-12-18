/**
 * The Leads audit before the demo (2026-12-19):
 * - Searching an exact email, "jonahmizrahi888@gmail.com", found 6 leads: its digits ("888") were
 *   matched against phone numbers. Now only a search typed as a number (digits with spaces, dashes,
 *   dots, parentheses, a leading +) searches phones; the board, the list and Find share `searchDigits`.
 * - "Recently moved" put every HighLevel import first (an imported lead's stage date is the import),
 *   so a real move was hundreds of rows down. Known stage dates come first now, the newest first.
 * - "Longest since contact" opened with Not interested leads nobody needs to contact: Signed and Not
 *   interested now follow the open stages.
 * - "Name, A to Z" put leads with no name first ("(206) 313-3548" before "Aandy C. Chia").
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { parseLeadsParams } from "@/lib/leads/params";
import { readList } from "@/lib/leads/queries";
import type { ListSort } from "@/lib/leads/types";
import { searchDigits } from "@/lib/phone";

const ME = "11111111-1111-4111-8111-111111111111";
const clock = { today: "2026-12-19", tz: "America/New_York", now: new Date("2026-12-19T15:00:00Z") };

describe("searchDigits", () => {
  it("is a phone search only for a number typed any way", () => {
    expect(searchDigits("+1 (917) 555-0123")).toBe("9175550123");
    expect(searchDigits("718.555.0142")).toBe("7185550142");
    expect(searchDigits("207-546-2254")).toBe("2075462254");
    expect(searchDigits(" 917 555 ")).toBe("917555");
    expect(searchDigits("+44 7911 123456")).toBe("447911123456");
    // An email or a name with digits in it never searches phones.
    expect(searchDigits("jonahmizrahi888@gmail.com")).toBe("");
    expect(searchDigits("Unit 2128")).toBe("");
    expect(searchDigits("917-555-0123 x2")).toBe("");
    // Too few digits to mean something.
    expect(searchDigits("12")).toBe("");
    expect(searchDigits("(1)")).toBe("");
  });
});

describe("the list", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });
  afterEach(async () => db.close());

  const add = async (p: { name?: string | null; email?: string | null; phone?: string | null; origin?: string; stage?: string; firstSeen?: string; stageAt?: string; contactedAt?: string | null }) =>
    (
      await db.query<{ id: string }>(
        `insert into spiral.people (full_name, email, phone, origin, stage, first_seen_at, stage_changed_at, last_contacted_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
        [
          p.name ?? null,
          p.email ?? null,
          p.phone ?? null,
          p.origin ?? "manual",
          p.stage ?? "new",
          p.firstSeen ?? "2026-12-01T15:00:00Z",
          p.stageAt ?? p.firstSeen ?? "2026-12-01T15:00:00Z",
          p.contactedAt ?? null,
        ],
      )
    )[0].id;
  const names = async (sort: ListSort, q = "") => (await readList(db, { ...parseLeadsParams({}).filters, q }, ME, sort, 50, clock)).rows.map((r) => r.name);

  it("finds an email by its words, never by phones that share its digits", async () => {
    await add({ name: "Jonah Mizrahi", email: "jonahmizrahi888@gmail.com" });
    await add({ name: "Eight Eight", email: "ee@x.com", phone: "2128880000" });
    await add({ name: "Toll Free", phone: "8885550100" });
    await add({ name: "Jane Doe", email: "jane@x.com", phone: "9175550123" });
    await add({ phone: "7185550142", origin: "phone" });
    await add({ name: "Dana Reed", phone: "2075462254" });

    expect(await names("newest", "jonahmizrahi888@gmail.com")).toEqual(["Jonah Mizrahi"]);
    // Typed as a number, the digits search phones (and the words still search names and emails).
    expect((await names("newest", "888")).sort()).toEqual(["Eight Eight", "Jonah Mizrahi", "Toll Free"]);
    expect(await names("newest", "+1 (917) 555-0123")).toEqual(["Jane Doe"]);
    expect(await names("newest", "718.555.0142")).toEqual(["(718) 555-0142"]);
    expect(await names("newest", "207-546-2254")).toEqual(["Dana Reed"]);
    expect(await names("newest", "jane")).toEqual(["Jane Doe"]);
  });

  it("Recently moved: stages someone moved first, the newest first; HighLevel's import dates after", async () => {
    const moved = await add({ name: "Moved Back", origin: "highlevel", stageAt: "2026-12-10T15:00:00Z", firstSeen: "2026-11-01T15:00:00Z" });
    await db.query("insert into spiral.lead_events (person_id, kind, at) values ($1, 'stage', '2026-12-10T15:00:00Z')", [moved]);
    await add({ name: "Imported Late", origin: "highlevel", stageAt: "2026-12-15T15:00:00Z", firstSeen: "2026-11-01T15:00:00Z" });
    await add({ name: "Imported Early", origin: "highlevel", stageAt: "2026-12-14T15:00:00Z", firstSeen: "2026-11-01T15:00:00Z" });
    await add({ name: "Came In", origin: "website", stageAt: "2026-12-05T15:00:00Z", firstSeen: "2026-12-05T15:00:00Z" });
    expect(await names("moved")).toEqual(["Moved Back", "Came In", "Imported Late", "Imported Early"]);
  });

  it("Longest since contact: never contacted, then the longest since; Signed and Not interested last", async () => {
    await add({ name: "Lost Long Ago", stage: "not_interested", firstSeen: "2025-01-01T15:00:00Z" });
    await add({ name: "Signed Long Ago", stage: "signed", firstSeen: "2025-02-01T15:00:00Z" });
    await add({ name: "Never Called", stage: "new", firstSeen: "2026-12-10T15:00:00Z" });
    await add({ name: "Called In June", stage: "contacted", firstSeen: "2026-05-01T15:00:00Z", contactedAt: "2026-06-01T15:00:00Z" });
    await add({ name: "Called Yesterday", stage: "thinking", firstSeen: "2026-04-01T15:00:00Z", contactedAt: "2026-12-18T15:00:00Z" });
    expect(await names("contact")).toEqual(["Never Called", "Called In June", "Called Yesterday", "Lost Long Ago", "Signed Long Ago"]);
  });

  it("Name, A to Z: named leads first, then those known only by an email, then by a number", async () => {
    await add({ phone: "2063133548", origin: "phone" });
    await add({ email: "zed@x.com" });
    await add({ email: "abe@x.com" });
    await add({ name: "Zoe Young" });
    await add({ name: "aandy C. Chia" });
    expect(await names("name")).toEqual(["aandy C. Chia", "Zoe Young", "abe@x.com", "zed@x.com", "(206) 313-3548"]);
  });
});
