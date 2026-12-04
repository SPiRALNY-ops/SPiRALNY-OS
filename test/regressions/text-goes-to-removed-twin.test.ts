/**
 * Regression (a bug fixed in review): personForPhone picks the person for a number by `order by (origin = 'lead_sheet'), first_seen_at`,
 * never preferring someone still on the board. When a removed lead and a lead on the board share a
 * number (the same person signed up again with another email after being removed, a shared office
 * line), every text and call from that number goes to the removed one: it's off the board, nobody is
 * alerted, and the lead on the board never shows the message.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { receiveSms } from "@/lib/messaging/inbound";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, role, cell_phone, text_alerts) values ('11111111-1111-4111-8111-111111111111', 'sam@spiralny.com', 'team', '+16465550000', true)");
});
afterEach(async () => db.close());

it("a text from a number goes to the lead on the board, not to a removed lead with the same number", async () => {
  const [{ id: old }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, first_seen_at, removed_at) values ('Jane Doe', 'jane.old@x.com', '9175550134', 'website', now() - interval '60 days', now() - interval '30 days') returning id",
  );
  const [{ id: current }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, first_seen_at) values ('Jane Doe', 'jane@x.com', '9175550134', 'website', now() - interval '2 days') returning id",
  );
  const r = await receiveSms(db, { sid: "SM1", from: "+19175550134", to: "+16465510590", body: "Hi, are you still hiring?", media: [], optOutType: null }, { appUrl: null });
  expect(old).not.toBe(current);
  expect(r.personId).toBe(current);
  // The team hears about it.
  expect(await db.query("select to_address from spiral.messages where purpose = 'alert'")).toEqual([{ to_address: "+16465550000" }]);
});
