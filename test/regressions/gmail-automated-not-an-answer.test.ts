/**
 * Mail sent as info@ from outside Spiral OS lands in Gmail's Sent like a reply the team typed. A
 * HighLevel drip, a Zap or a mail merge (an unsubscribe header, bulk) was kept as the team's own
 * words: it cleared the "reply" chip on a lead whose question nobody had answered and stood on the
 * card as the last message. It's now kept as automated mail, still shown "from Gmail". A reply
 * typed in Gmail to a lead taken off the board leaves that lead as it is.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { writeMarker } from "@/lib/sync/lease";
import { importMail } from "@/lib/messaging/inbound";
import { NEEDS_REPLY_SQL } from "@/lib/leads/attention";
import { buildHistory, type MessageRow } from "@/lib/leads/history";
import { fakeMailbox } from "./fake-mailbox";

let db: Db;
let jane: string;
let box: ReturnType<typeof fakeMailbox>;
const T0 = Date.parse("2026-12-03T15:00:00Z");
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane Doe', 'jane@x.com', 'website') returning id");
  await writeMarker(db, "gmail_history_id", "100");
  await writeMarker(db, "gmail_import_at", new Date().toISOString());
  box = fakeMailbox();
  box.deliver({ id: "q1", threadId: "t1", labels: ["INBOX"], at: T0, headers: { From: "Jane <jane@x.com>", To: "info@spiralny.com", Subject: "Question", "Message-ID": "<q1@x.com>" }, text: "Is the 100% plan still open?" });
});
afterEach(async () => db.close());

const run = () => importMail({ db, mailbox: box, mailAddress: "info@spiralny.com" });
const needsReply = async () => (await db.query<{ needs: boolean }>(`select ${NEEDS_REPLY_SQL} as needs from spiral.people p where p.id = $1`, [jane]))[0].needs;

it("a drip sent through info@'s Gmail is automated mail, not the team's answer", async () => {
  box.deliver({
    id: "d1",
    threadId: "t2",
    labels: ["SENT"],
    at: T0 + 30 * 60_000,
    headers: { From: "SPiRALNY <info@spiralny.com>", To: "jane@x.com", Subject: "5 reasons agents love SPiRALNY", "List-Unsubscribe": "<https://x.example/u/abc>", Precedence: "bulk" },
    text: "Hi Jane, here are 5 reasons...",
  });
  await run();
  expect(await needsReply()).toBe(true);
  const rows = await db.query<MessageRow>(
    "select id, channel, direction, sent_at as at, subject, sender_id, null as sender_name, purpose, provider, from_name, sent_outside from spiral.messages where direction = 'out'",
  );
  expect(rows).toEqual([expect.objectContaining({ purpose: "automated", sent_outside: true })]);
  // Still shown as sent from Gmail, never as Spiral OS's own automation.
  const lines = buildHistory({ events: [], forms: [], instantly: [], messages: rows, actorName: () => "?", moment: () => "" });
  expect(lines.map((l) => `${l.actor} ${l.text}`)).toEqual(["Spiral NY emailed them from Gmail: “5 reasons agents love SPiRALNY”"]);
});

it("a reply typed in Gmail still answers her", async () => {
  box.deliver({
    id: "r1",
    threadId: "t1",
    labels: ["SENT"],
    at: T0 + 30 * 60_000,
    headers: { From: "Marcel <info@spiralny.com>", To: "jane@x.com", Subject: "Re: Question", "In-Reply-To": "<q1@x.com>" },
    text: "Yes, it is.",
  });
  await run();
  expect(await needsReply()).toBe(false);
  expect(await db.query("select purpose, sent_outside from spiral.messages where direction = 'out'")).toEqual([{ purpose: "conversation", sent_outside: true }]);
  expect((await db.query<{ stage: string }>("select stage from spiral.people where id = $1", [jane]))[0].stage).toBe("contacted");
});

it("a reply typed in Gmail to a lead taken off the board leaves them as they are", async () => {
  await run();
  await db.query("update spiral.people set removed_at = now() where id = $1", [jane]);
  box.deliver({
    id: "r2",
    threadId: "t1",
    labels: ["SENT"],
    at: T0 + 30 * 60_000,
    headers: { From: "info@spiralny.com", To: "jane@x.com", "In-Reply-To": "<q1@x.com>" },
    text: "Yes.",
  });
  await run();
  expect(await db.query("select stage, first_contacted_at from spiral.people where id = $1", [jane])).toEqual([{ stage: "new", first_contacted_at: null }]);
  expect(await db.query("select type from spiral.automation_events where person_id = $1 and type = 'contact.made'", [jane])).toEqual([]);
});
