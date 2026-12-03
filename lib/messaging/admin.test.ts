/**
 * The Settings page's changes on embedded Postgres: each person's alert cell and signature,
 * templates (names, subjects, merge-field typos), tags (rename, delete everywhere with history),
 * the opt-out list, and where "Send a test to me" goes.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { addTag } from "@/lib/leads/messaging";
import {
  addOptOut,
  archiveTemplate,
  deleteTag,
  listOptOuts,
  listTemplates,
  readProfile,
  removeOptOut,
  renameTag,
  saveProfile,
  saveTemplate,
  testAddress,
  type TemplateInput,
} from "./admin";
import { suppress } from "./outbox";
import { unknownFields } from "./render";

const ME = "11111111-1111-4111-8111-111111111111";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'Owner@Example.com', 'Marcel', 'owner')", [ME]);
});
afterEach(async () => {
  await db.close();
});

describe("my alerts and signature", () => {
  it("saves a cell in E.164, the alerts switch and the signature; refuses a bad number", async () => {
    expect(await readProfile(db, ME)).toEqual({ cellPhone: null, textAlerts: true, emailSignature: null });
    expect(await saveProfile(db, ME, { cellPhone: "(917) 555-0199", textAlerts: false, emailSignature: "  Marcel\nSpiral NY  " })).toEqual({ ok: true });
    expect(await readProfile(db, ME)).toEqual({ cellPhone: "+19175550199", textAlerts: false, emailSignature: "Marcel\nSpiral NY" });
    expect(await saveProfile(db, ME, { cellPhone: "555", textAlerts: true, emailSignature: null })).toEqual({ ok: false, error: "That cell number doesn't look right." });
    expect(await saveProfile(db, "22222222-2222-4222-8222-222222222222", { cellPhone: null, textAlerts: true, emailSignature: null })).toMatchObject({ ok: false });
    expect(await testAddress(db, ME, "email")).toBe("owner@example.com");
    expect(await testAddress(db, ME, "sms")).toBe("+19175550199");
  });
});

describe("templates", () => {
  const t = (over: Partial<TemplateInput> = {}): TemplateInput => ({
    id: null,
    name: "Welcome",
    channel: "email",
    subject: "Welcome to Spiral NY, {{first_name|there}}",
    body: "Hi {{first_name|there}}",
    format: "text",
    ...over,
  });

  it("creates, edits and deletes; names are unique per channel, ignoring case", async () => {
    const made = await saveTemplate(db, ME, t());
    expect(made).toMatchObject({ ok: true });
    const id = (made as { id: string }).id;
    expect(await saveTemplate(db, ME, t({ name: "WELCOME" }))).toMatchObject({ ok: false, error: "There's already a email template called “WELCOME”." });
    // The same name as a text is fine.
    expect(await saveTemplate(db, ME, t({ channel: "sms", subject: null }))).toMatchObject({ ok: true });
    expect(await saveTemplate(db, ME, t({ id, body: "Edited {{my_first_name}}" }))).toEqual({ ok: true, id });
    expect((await listTemplates(db)).map((x) => [x.channel, x.name, x.body])).toEqual([
      ["email", "Welcome", "Edited {{my_first_name}}"],
      ["sms", "Welcome", "Hi {{first_name|there}}"],
    ]);
    await archiveTemplate(db, ME, { id });
    expect((await listTemplates(db)).map((x) => x.channel)).toEqual(["sms"]);
    expect(await saveTemplate(db, ME, t({ id, body: "x" }))).toMatchObject({ ok: false, error: "That template was deleted. Refresh to see the latest." });
    // Its name is free again.
    expect(await saveTemplate(db, ME, t())).toMatchObject({ ok: true });
  });

  it("catches typos in merge fields, and what doesn't fit the channel", async () => {
    expect(await saveTemplate(db, ME, t({ body: "Hi {{frist_name}}" }))).toEqual({
      ok: false,
      error: "Spiral OS doesn't know {{frist_name}}. Use “Insert a field” to pick one.",
    });
    expect(await saveTemplate(db, ME, t({ subject: "  " }))).toMatchObject({ ok: false, error: "Give the email a subject." });
    expect(await saveTemplate(db, ME, t({ channel: "sms", subject: null, format: "html" }))).toMatchObject({ ok: false });
    expect(await saveTemplate(db, ME, t({ name: " " }))).toMatchObject({ ok: false, error: "Name the template." });
    expect(await saveTemplate(db, ME, t({ body: "  " }))).toMatchObject({ ok: false, error: "Write the message." });
    expect(unknownFields("{{contact.first_name}} {{ my_name }} {{zip}} {{zip}}")).toEqual(["zip"]);
  });
});

describe("tags", () => {
  it("renames (refusing a clash) and deletes everywhere, writing each lead's history", async () => {
    const [a] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ('a@x.com', 'website') returning id");
    const [b] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ('b@x.com', 'website') returning id");
    const tag = ((await addTag(db, ME, { id: a.id, name: "hot" })) as { tagId: string }).tagId;
    await addTag(db, ME, { id: b.id, name: "hot" });
    await addTag(db, ME, { id: b.id, name: "cold" });
    expect(await renameTag(db, ME, { id: tag, name: "Cold" })).toEqual({ ok: false, error: "There's already a tag called “Cold”." });
    expect(await renameTag(db, ME, { id: tag, name: "  Hot   lead " })).toEqual({ ok: true });
    expect(await deleteTag(db, ME, { id: tag })).toEqual({ ok: true, people: 2 });
    expect(await db.query("select name from spiral.tags")).toEqual([{ name: "cold" }]);
    expect(await db.query("select count(*)::int as n from spiral.lead_events where kind = 'tag_removed' and data->>'tag' = 'Hot lead'")).toEqual([{ n: 2 }]);
    expect(await deleteTag(db, ME, { id: tag })).toEqual({ ok: true, people: 0 });
  });
});

describe("the opt-out list", () => {
  it("adds by hand (normalized, matched to the lead), lists and searches, and removes all but STOP", async () => {
    const [jane] = await db.query<{ id: string }>("insert into spiral.people (email, phone, origin) values ('jane@x.com', '9175550134', 'website') returning id");
    expect(await addOptOut(db, ME, { channel: "sms", address: "(917) 555-0134" })).toEqual({ ok: true });
    expect(await addOptOut(db, ME, { channel: "sms", address: "917-555-0134" })).toEqual({ ok: false, error: "That one is already on the list." });
    expect(await addOptOut(db, ME, { channel: "email", address: " Jane@X.com " })).toEqual({ ok: true });
    expect(await addOptOut(db, ME, { channel: "email", address: "9175550134" })).toMatchObject({ ok: false });
    expect(await addOptOut(db, ME, { channel: "sms", address: "jane@x.com" })).toMatchObject({ ok: false });
    await suppress(db, { channel: "sms", address: "+16465550100", reason: "stop" });

    // One row per person: Jane's email and texts together; the unknown number on its own.
    const all = await listOptOuts(db, { q: "", limit: 50 });
    expect(all.total).toBe(2);
    const janes = all.groups.find((g) => g.person?.id === jane.id)!;
    expect(janes.optOuts.map((o) => [o.channel, o.address, o.label]).sort()).toEqual([
      ["email", "jane@x.com", "set by the team"],
      ["sms", "+19175550134", "set by the team"],
    ]);
    expect(all.groups.find((g) => !g.person)?.optOuts.map((o) => o.address)).toEqual(["+16465550100"]);
    expect((await listOptOuts(db, { q: "555-0100", limit: 50 })).groups.flatMap((g) => g.optOuts.map((o) => o.address))).toEqual(["+16465550100"]);
    // A name, email or phone finds all of that person's opt-outs.
    expect((await listOptOuts(db, { q: "JANE", limit: 50 })).groups.flatMap((g) => g.optOuts.map((o) => o.address)).sort()).toEqual(["+19175550134", "jane@x.com"]);
    // A page at a time, newest first.
    const first = await listOptOuts(db, { q: "", limit: 1 });
    const second = await listOptOuts(db, { q: "", limit: 1, offset: 1 });
    expect([first.total, first.groups.length, second.groups.length]).toEqual([2, 1, 1]);
    expect(first.groups[0].key).not.toBe(second.groups[0].key);

    expect(await removeOptOut(db, ME, { channel: "sms", address: "+16465550100" })).toMatchObject({ ok: false, error: expect.stringContaining("START") });
    expect(await removeOptOut(db, ME, { channel: "email", address: "jane@x.com" })).toEqual({ ok: true });
    expect((await db.query<{ kind: string }>("select kind from spiral.lead_events where person_id = $1 order by id", [jane.id])).map((e) => e.kind)).toEqual([
      "opted_out",
      "opted_out",
      "opted_in",
    ]);
  });
});
