/**
 * Many leads at once, from the list: each goes through the single-lead change (its history line, its
 * automation event, a move only from the stage it was in), a lead changed meanwhile is skipped, and
 * Undo puts things back. The export reads the same filters, or just the leads chosen.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { csvCell } from "@/lib/highlevel/archive";
import { bulkAssign, bulkMove, bulkRemove, bulkRestore, bulkTag } from "./bulk";
import { exportRows } from "./queries";
import type { Filters } from "./types";

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const none: Filters = { q: "", stage: null, plan: null, source: null, state: null, origin: null, tag: null, assigned: null, show: null };
let db: Db;

const lead = async (name: string, stage = "new") =>
  (await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage) values ($1, $2, 'manual', $3) returning id", [name, `${name.split(" ")[0].toLowerCase()}@example.com`, stage]))[0].id;
const stages = async () => (await db.query<{ full_name: string; stage: string }>("select full_name, stage from spiral.people order by full_name")).map((r) => `${r.full_name}: ${r.stage}`);
const events = async (kind: string) => (await db.query<{ n: number }>("select count(*)::int as n from spiral.lead_events where kind = $1", [kind]))[0].n;

describe("many leads at once", () => {
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'me@spiralny.com', 'Mia', 'team'), ($2, 'sam@spiralny.com', 'Sam', 'team')", [ME, SAM]);
  });

  it("moves each from the stage it was in, skips one someone moved first, and Undo moves them back", async () => {
    const [a, b, c] = [await lead("Ann Lee"), await lead("Bo Diaz"), await lead("Cy Fox", "contacted")];
    // Someone moves Bo while the list is open.
    await db.query("update spiral.people set stage = 'thinking' where id = $1", [b]);
    const r = await bulkMove(db, ME, { items: [{ id: a, from: "new", to: "contacted" }, { id: b, from: "new", to: "contacted" }, { id: c, from: "contacted", to: "contacted" }] });
    expect(r).toMatchObject({ ok: true, done: 1, skipped: 1 });
    expect(await stages()).toEqual(["Ann Lee: contacted", "Bo Diaz: thinking", "Cy Fox: contacted"]);
    expect(await events("stage")).toBe(1);
    expect(await db.query("select count(*)::int as n from spiral.automation_events where type = 'stage.changed'")).toEqual([{ n: 1 }]);
    expect(await bulkMove(db, ME, { items: [{ id: a, from: "contacted", to: "new" }] })).toMatchObject({ ok: true, done: 1, skipped: 0 });
    expect(await stages()).toEqual(["Ann Lee: new", "Bo Diaz: thinking", "Cy Fox: contacted"]);
  });

  it("assigns, tags (once each), removes and restores, with a history line for each lead", async () => {
    const ids = [await lead("Ann Lee"), await lead("Bo Diaz")];
    expect(await bulkAssign(db, ME, { ids, userId: SAM })).toMatchObject({ ok: true, done: 2, skipped: 0 });
    expect(await bulkAssign(db, ME, { ids, userId: "33333333-3333-4333-8333-333333333333" })).toMatchObject({ ok: false, error: "That teammate can't be found." });
    expect(await events("assigned")).toBe(2);
    expect(await bulkTag(db, ME, { ids, name: "Open house" })).toMatchObject({ ok: true, done: 2 });
    await bulkTag(db, ME, { ids, name: "open house" });
    expect(await db.query("select count(*)::int as n from spiral.person_tags")).toEqual([{ n: 2 }]);
    expect(await bulkRemove(db, ME, { ids })).toMatchObject({ ok: true, done: 2 });
    expect(await db.query("select count(*)::int as n from spiral.people where removed_at is not null")).toEqual([{ n: 2 }]);
    await bulkRestore(db, ME, { ids });
    expect(await db.query("select count(*)::int as n from spiral.people where removed_at is null")).toEqual([{ n: 2 }]);
  });

  it("exports what the list's filters show, or just the leads chosen, never removed ones", async () => {
    const [a, b] = [await lead("Ann Lee"), await lead("=HYPERLINK(evil)", "signed")];
    await lead("Cy Fox", "contacted");
    await db.query("update spiral.people set removed_at = now() where full_name = 'Cy Fox'");
    expect((await exportRows(db, { filters: none, sort: "name", ids: null }, ME)).map((r) => r.full_name)).toEqual(["=HYPERLINK(evil)", "Ann Lee"]);
    expect((await exportRows(db, { filters: { ...none, stage: "signed" }, sort: "name", ids: null }, ME)).map((r) => r.full_name)).toEqual(["=HYPERLINK(evil)"]);
    expect((await exportRows(db, { filters: none, sort: "name", ids: [a] }, ME)).map((r) => r.full_name)).toEqual(["Ann Lee"]);
    expect(await exportRows(db, { filters: none, sort: "name", ids: [b, "44444444-4444-4444-8444-444444444444"] }, ME)).toHaveLength(1);
    // A name a spreadsheet would run as a formula is written as text.
    expect(csvCell("=HYPERLINK(evil)")).toBe("'=HYPERLINK(evil)");
  });
});
