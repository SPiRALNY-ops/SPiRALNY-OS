/**
 * A contact who first qualifies during a change check (they text back during the side-by-side
 * week) is brought over with their notes and every email (readPerson reads a new person's emails
 * in full), but the messages phase of a change check only reads HighLevel's export since the
 * marker. Their earlier texts and calls (the text they are answering) are never copied: their
 * conversation in Spiral OS starts with a reply to nothing, and only "Read everything again"
 * would ever bring the rest.
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, msg, NOW, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a contact who comes across in a change check brings their earlier texts too", async () => {
  const w = emptyWorld();
  // Zoe only ever got HighLevel's automated texts: no reason to come across yet.
  w.contacts.push(contact("zoe", { firstName: "Zoe", phone: "+16465550177", lastActivity: daysAgo(20) }));
  w.messages.push(msg("m-zoe-drip", "zoe", { source: "workflow", body: "Still thinking about joining SPiRALNY? Reply YES and we'll call.", dateAdded: daysAgo(20) }));
  w.messages.push(msg("m-zoe-call", "zoe", { messageType: "TYPE_CALL", direction: "outbound", source: "workflow", body: "", dateAdded: daysAgo(19), meta: { callStatus: "no-answer" } }));
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  expect(await db.query("select 1 from spiral.people where phone = '6465550177'")).toEqual([]);

  // During the side-by-side week Zoe texts back (to HighLevel's number); the change check runs.
  const later = new Date(NOW.getTime() + 60_000).toISOString();
  w.messages.push(msg("m-zoe-yes", "zoe", { direction: "inbound", body: "Yes, call me tomorrow", dateAdded: later }));
  w.contacts[0].dateUpdated = later;
  w.contacts[0].lastActivity = later;
  s.deps.now = () => new Date(NOW.getTime() + 20 * 60_000);
  await startRun(db, "changes", null);
  await s.runToEnd();

  const [zoe] = await db.query<{ id: string }>("select id from spiral.people where phone = '6465550177'");
  expect(zoe).toBeTruthy();
  const copied = (await db.query<{ provider_id: string }>("select provider_id from spiral.messages where person_id = $1 order by created_at", [zoe.id])).map((r) => r.provider_id);
  // The text she answered (and the call before it) belong to her conversation.
  expect(copied).toEqual(["m-zoe-drip", "m-zoe-call", "m-zoe-yes"]);
});
