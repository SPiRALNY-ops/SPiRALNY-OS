/**
 * Review round 4's smaller server findings, one test each:
 * - A call in that someone answered stayed "unread" (a dot and the unread chip for a talk already had).
 * - Cancel on a scheduled message reached any queued message by id, a team alert or a test included.
 * - Try it held texts by a fixed 9 AM to 8 PM, not Settings → Sending's quiet hours, and showed a text
 *   held past its latest time as going out in the morning (the outbox lets it go unsent).
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { dialEnded, startInboundCall } from "@/lib/calls/store";
import { DefinitionSchema } from "@/lib/automations/definition";
import { dryRun } from "@/lib/automations/dry-run";
import { cancelScheduled } from "@/lib/leads/messaging";
import { readSettings, writeSettings } from "@/lib/messaging/settings";

const ME = "11111111-1111-4111-8111-111111111111";
const TZ = "America/New_York";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("a call in that someone answered isn't left unread; a missed one is", async () => {
  const answered = await startInboundCall(db, { callSid: `CA${"1".repeat(32)}`, from: "+19175550123", to: "+16465510590" });
  await dialEnded(db, answered.messageId, { status: "completed", duration: "65", bridged: "true" });
  const missed = await startInboundCall(db, { callSid: `CA${"2".repeat(32)}`, from: "+19175550123", to: "+16465510590" });
  await dialEnded(db, missed.messageId, { status: "no-answer", duration: "0" });
  const rows = await db.query<{ id: string; read: boolean }>("select id, read_at is not null as read from spiral.messages where id = any($1::uuid[])", [[answered.messageId, missed.messageId]]);
  expect(Object.fromEntries(rows.map((r) => [r.id === answered.messageId ? "answered" : "missed", r.read]))).toEqual({ answered: true, missed: false });
});

it("Cancel stops a message to a lead, never a team alert", async () => {
  const [{ id: person }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', 'jane@x.com', 'website') returning id");
  const add = async (purpose: string, personId: string | null) =>
    (
      await db.query<{ id: string }>(
        `insert into spiral.messages (person_id, channel, direction, status, purpose, to_address, body_text) values ($1, 'sms', 'out', 'queued', $2, '+19175550123', 'Hi') returning id`,
        [personId, purpose],
      )
    )[0].id;
  const alert = await add("alert", person);
  const mine = await add("conversation", person);
  expect(await cancelScheduled(db, ME, { messageId: alert })).toMatchObject({ ok: false });
  expect(await cancelScheduled(db, ME, { messageId: mine })).toEqual({ ok: true });
});

it("Try it holds texts by Settings' quiet hours, and lets one go that would be too late by the morning", async () => {
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, phone, origin, stage) values ('Jane Doe', '9175550123', 'phone', 'new') returning id");
  const def = (maxLateMinutes: number) =>
    DefinitionSchema.parse({ trigger: { event: "tag.added" }, steps: [{ id: "t1", type: "text", body: "Hi {{first_name|there}}, it's SPiRALNY. Reply STOP to opt out.", maxLateMinutes, quietHours: "defer" }] });
  // 8:30 AM in New York.
  const now = new Date("2026-12-04T13:30:00Z");
  const first = async (maxLate: number) => {
    const r = await dryRun(db, def(maxLate), id, { now, timeZone: TZ, appUrl: null });
    if (!r.ok) throw new Error(r.error);
    return r.steps.find((s) => s.text.includes("text") || s.text.includes("Text"))!;
  };
  // Default quiet hours (9 AM): held until 9.
  expect(await first(1440)).toMatchObject({ kind: "send", text: "Texts (917) 555-0123 (held until the morning)" });
  // It may be at most 10 minutes late: by 9 it's past that, so it's let go.
  expect((await first(10)).kind).toBe("skip");
  // Settings say texts may go from 8 AM: it goes now.
  await writeSettings(db, null, { ...(await readSettings(db)), quietHours: { start: 8, end: 21 } });
  expect(await first(10)).toMatchObject({ kind: "send", text: "Texts (917) 555-0123" });
});
