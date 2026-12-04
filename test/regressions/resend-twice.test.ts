/**
 * Regression (a bug fixed in review): queueResend locks the failed message and marks it error_code = 'resent', but never checks
 * that mark. A second "Send again" (a double click, two teammates on the same lead, a page not yet
 * refreshed) queues a second copy: the lead gets the message twice.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";
import { queueResend } from "@/lib/leads/messaging";

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
let db: Db;
let jane: string;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" } });
  [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, phone, origin) values ('Jane Doe', 'jane@x.com', '9175550134', 'website') returning id");
});
afterEach(async () => db.close());

it("a failed message is sent again once, however many times Send again is pressed", async () => {
  const [{ id }] = await db.query<{ id: string }>(
    `insert into spiral.messages (person_id, channel, direction, status, purpose, to_address, body_text, sender_id, error)
     values ($1, 'sms', 'out', 'failed', 'conversation', '+19175550134', 'Hi Jane', $2, 'Carrier said no') returning id`,
    [jane, ME],
  );
  const [a, b] = await Promise.all([queueResend(db, ME, { messageId: id }), queueResend(db, SAM, { messageId: id })]);
  expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
  const copies = await db.query("select id from spiral.messages where person_id = $1 and status = 'queued'", [jane]);
  expect(copies).toHaveLength(1);
});

it("a failed call can't be 'sent again' as a queued message the outbox can never send", async () => {
  const [{ id }] = await db.query<{ id: string }>(
    `insert into spiral.messages (person_id, channel, direction, status, purpose, to_address, body_text, sender_id, error, call_state)
     values ($1, 'call', 'out', 'failed', 'conversation', '+19175550134', '', $2, 'Twilio refused', 'ended') returning id`,
    [jane, ME],
  );
  const r = await queueResend(db, ME, { messageId: id });
  expect(r.ok).toBe(false);
  expect(await db.query("select channel, status from spiral.messages where status = 'queued'")).toEqual([]);
});
