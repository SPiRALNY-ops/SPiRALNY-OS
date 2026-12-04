/**
 * Regression (a bug fixed in review): saveContacts lifts an imported opt-out when one HighLevel contact no longer blocks the
 * channel, even though another HighLevel contact with the same number (a duplicate HighLevel kept)
 * still has Do Not Disturb on it. Spiral OS may then text a number HighLevel still blocks.
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { contact, emptyWorld, NOW, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("keeps a number blocked while any HighLevel contact with it still has Do Not Disturb on", async () => {
  const w = emptyWorld();
  // The same person twice in HighLevel (one per email they used), both opted out of texts.
  w.contacts.push(contact("dup1", { email: "lee@work.example", phone: "+19175550150", dndSettings: { SMS: { status: "permanent" } } }));
  w.contacts.push(contact("dup2", { email: "lee@home.example", phone: "+19175550150", dndSettings: { SMS: { status: "permanent" } } }));
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select channel, address from spiral.suppressions")).toEqual([{ channel: "sms", address: "+19175550150" }]);

  // Someone clears DND on one of the two copies in HighLevel; the other still blocks the number.
  w.contacts[0].dndSettings = {};
  w.contacts[0].dateUpdated = new Date(NOW.getTime() + 60_000).toISOString();
  // The next change check reads only the contact that changed.
  await startRun(db, "changes", null);
  await s.runToEnd();
  expect(await db.query("select opted_out from spiral.highlevel_contacts where contact_id = 'dup2'")).toEqual([{ opted_out: ["sms"] }]);
  expect(await db.query("select channel, address from spiral.suppressions")).toEqual([{ channel: "sms", address: "+19175550150" }]);
});
