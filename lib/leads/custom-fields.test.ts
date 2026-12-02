/**
 * Custom fields on embedded Postgres: defining them (keys, clashes, choices), setting a lead's
 * value by its kind's rules, protecting it from imports, and the history line it writes.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { archiveFieldDef, checkValue, createFieldDef, keyFor, leadFields, listFieldDefs, restoreFieldDef, setLeadField, updateFieldDef } from "./custom-fields";
import { readRecord } from "./queries";

const ME = "11111111-1111-4111-8111-111111111111";
let db: Db;
let jane: string;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', 'j@x.com', 'website') returning id");
});
afterEach(async () => {
  await db.close();
});

describe("defining fields", () => {
  it("makes a key from the label, unique, and keeps the order they were made in", async () => {
    expect(keyFor("Agent LinkedIn", new Set())).toBe("agent_linkedin");
    expect(keyFor("Agent LinkedIn", new Set(["agent_linkedin"]))).toBe("agent_linkedin_2");
    expect(keyFor("2nd phone", new Set())).toBe("f_2nd_phone");
    expect(keyFor("!!!", new Set())).toBe("field");
    expect(await createFieldDef(db, { label: "Your Bio", kind: "long_text", options: [] })).toEqual({ ok: true, key: "your_bio" });
    expect(await createFieldDef(db, { label: "Agent Instagram", kind: "url", options: [] })).toEqual({ ok: true, key: "agent_instagram" });
    expect(await createFieldDef(db, { label: "your bio", kind: "text", options: [] })).toMatchObject({ ok: false, error: "There's already a field called “your bio”." });
    expect((await listFieldDefs(db)).map((f) => f.label)).toEqual(["Your Bio", "Agent Instagram"]);
  });

  it("a choice field needs at least two choices; renames and new choices keep the values", async () => {
    expect(await createFieldDef(db, { label: "Industry", kind: "select", options: ["Residential"] })).toMatchObject({ ok: false });
    await createFieldDef(db, { label: "Industry", kind: "select", options: [" Residential ", "Commercial", "Residential", ""] });
    expect((await listFieldDefs(db))[0].options).toEqual(["Residential", "Commercial"]);
    await setLeadField(db, ME, { id: jane, key: "industry", value: "Commercial" });
    expect(await updateFieldDef(db, { key: "industry", label: "Real estate focus", options: ["Residential", "Rentals"] })).toEqual({ ok: true });
    const [f] = await leadFields(db, jane);
    expect(f).toMatchObject({ label: "Real estate focus", options: ["Residential", "Rentals"], value: "Commercial" });
  });

  it("archiving hides a field (values kept) and it can come back unless its name was reused", async () => {
    await createFieldDef(db, { label: "Notes from HighLevel", kind: "long_text", options: [] });
    await setLeadField(db, ME, { id: jane, key: "notes_from_highlevel", value: "Old note" });
    await archiveFieldDef(db, { key: "notes_from_highlevel" });
    expect(await leadFields(db, jane)).toEqual([]);
    expect((await listFieldDefs(db, { archived: true }))[0]).toMatchObject({ archived: true });
    expect(await restoreFieldDef(db, { key: "notes_from_highlevel" })).toEqual({ ok: true });
    expect((await leadFields(db, jane))[0].value).toBe("Old note");
    await archiveFieldDef(db, { key: "notes_from_highlevel" });
    await createFieldDef(db, { label: "Notes from HighLevel", kind: "text", options: [] });
    expect(await restoreFieldDef(db, { key: "notes_from_highlevel" })).toMatchObject({ ok: false });
  });
});

describe("a lead's values", () => {
  it("are checked by kind", () => {
    const def = (kind: Parameters<typeof checkValue>[0]["kind"], options: string[] = []) => ({ kind, options, label: "X" });
    expect(checkValue(def("text"), "  hi  ")).toEqual({ ok: true, value: "hi" });
    expect(checkValue(def("text"), "")).toEqual({ ok: true, value: null });
    expect(checkValue(def("text"), "x".repeat(501))).toMatchObject({ ok: false });
    expect(checkValue(def("url"), "linkedin.com/in/jane")).toEqual({ ok: true, value: "https://linkedin.com/in/jane" });
    expect(checkValue(def("url"), "not a link")).toMatchObject({ ok: false });
    expect(checkValue(def("url"), "javascript:alert(1)")).toMatchObject({ ok: false });
    expect(checkValue(def("date"), "2026-12-02")).toEqual({ ok: true, value: "2026-12-02" });
    expect(checkValue(def("date"), "12/02/2026")).toMatchObject({ ok: false });
    expect(checkValue(def("number"), "1,250.5")).toEqual({ ok: true, value: "1250.5" });
    expect(checkValue(def("number"), "lots")).toMatchObject({ ok: false });
    expect(checkValue(def("select", ["A", "B"]), "B")).toEqual({ ok: true, value: "B" });
    expect(checkValue(def("select", ["A", "B"]), "C")).toMatchObject({ ok: false });
  });

  it("are set and cleared by hand, protected from imports, and written to the history", async () => {
    await createFieldDef(db, { label: "Agent LinkedIn", kind: "url", options: [] });
    expect(await setLeadField(db, ME, { id: jane, key: "agent_linkedin", value: "linkedin.com/in/jane" })).toEqual({ ok: true });
    expect(await setLeadField(db, ME, { id: jane, key: "agent_linkedin", value: "https://linkedin.com/in/jane" })).toEqual({ ok: true }); // same: no new line
    expect(await setLeadField(db, ME, { id: jane, key: "agent_linkedin", value: "nope" })).toMatchObject({ ok: false });
    expect(await setLeadField(db, ME, { id: jane, key: "agent_linkedin", value: "" })).toEqual({ ok: true });
    expect(await setLeadField(db, ME, { id: jane, key: "missing", value: "x" })).toMatchObject({ ok: false });
    const [p] = await db.query<{ fields: object; edited_fields: string[] }>("select fields, edited_fields from spiral.people where id = $1", [jane]);
    expect(p).toEqual({ fields: {}, edited_fields: ["fields.agent_linkedin"] });
    const rec = await readRecord(db, jane, ME, { today: "2026-12-02", tz: "America/New_York" });
    expect(rec!.history.map((h) => `${h.actor} ${h.text}`)).toEqual([
      "You cleared Agent LinkedIn",
      "You set Agent LinkedIn to “https://linkedin.com/in/jane”",
    ]);
  });

  it("aren't set on someone who isn't on the board", async () => {
    await createFieldDef(db, { label: "Bio", kind: "long_text", options: [] });
    await db.query("update spiral.people set removed_at = now() where id = $1", [jane]);
    expect(await setLeadField(db, ME, { id: jane, key: "bio", value: "x" })).toMatchObject({ ok: false });
  });
});
