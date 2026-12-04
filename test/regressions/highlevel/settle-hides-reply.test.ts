/**
 * Regression (a bug fixed in review): settleConversations marks the conversation done up to the newest *imported* message,
 * including HighLevel's automated emails. A real reply that came into Spiral OS (info@ via Gmail)
 * before HighLevel's workflow sent its next automated email is then hidden from "Needs reply".
 */
import { afterEach, expect, it } from "vitest";
import { NEEDS_REPLY_SQL } from "@/lib/leads/attention";
import { startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, msg, NOW, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("an automated HighLevel email copied over never hides a real reply that is still waiting on the team", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("pat", { firstName: "Pat", email: "pat@example.com", lastActivity: daysAgo(1) }));
  w.submissions.push({ id: "s-pat", contactId: "pat", formId: "f-contact", createdAt: daysAgo(3), others: { email: "pat@example.com" } });
  // HighLevel's workflow keeps emailing Pat during the side-by-side week (an hour ago).
  const hourAgo = new Date(NOW.getTime() - 3600_000).toISOString();
  w.messages.push(msg("m-pat-drip", "pat", { messageType: "TYPE_EMAIL", source: "workflow", subject: "Keep more of what you earn", body: "<p>Drip</p>", contentType: "text/html", dateAdded: hourAgo }));
  const s = await setup(w);
  db = s.db;

  // Pat is a lead in Spiral OS already and replied to info@ two hours ago (read by Gmail import).
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage) values ('Pat', 'pat@example.com', 'website', 'contacted') returning id");
  const twoHoursAgo = new Date(NOW.getTime() - 2 * 3600_000).toISOString();
  await db.query(
    `insert into spiral.messages (person_id, channel, direction, status, purpose, provider, provider_id, from_address, to_address, subject, body_text, created_at)
     values ($1, 'email', 'in', 'received', 'conversation', 'gmail', 'g-1', 'pat@example.com', 'info@spiralny.com', 'Re: joining', 'Yes, can we talk Friday?', $2)`,
    [id, twoHoursAgo],
  );
  const needs = async () => (await db.query<{ needs: boolean }>(`select (${NEEDS_REPLY_SQL}) as needs from spiral.people p where p.id = $1`, [id]))[0].needs;
  expect(await needs()).toBe(true);

  await startRun(db, "import", null);
  await s.runToEnd();
  // HighLevel's drip came across...
  expect((await db.query("select count(*)::int as n from spiral.messages where provider = 'highlevel' and person_id = $1", [id]))[0]).toEqual({ n: 1 });
  // ...but nobody has answered Pat's question: it must still need a reply.
  expect(await needs()).toBe(true);
});
